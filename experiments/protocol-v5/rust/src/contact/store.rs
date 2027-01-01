//! Local encrypted SQLite state for the native experiment. The caller supplies
//! a separate high-entropy storage key and local message IDs. Neither goes on
//! the wire. SQLite serializes competing writers before they read a chain.
use super::*;
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior, params};
use std::path::Path;

const IDENTITY: i64 = 1;
const SLOT: i64 = 2;
const CONTACT: i64 = 3;
const OUTBOX: i64 = 4;
const INBOX: i64 = 5;

pub struct Mailbox {
    db: Connection,
    binding: Binding,
}
struct Binding {
    owner: Address,
    key: Key,
}
impl Binding {
    fn aad(&self, kind: i64, id: &Address) -> [u8; 64] {
        hash(&[b"local database/v1", &self.owner, &kind.to_be_bytes(), id])
    }
    fn read(&self, db: &Connection, kind: i64, id: &Address) -> Result<Option<Zeroizing<Vec<u8>>>> {
        let row: Option<Vec<u8>> = db
            .query_row(
                "SELECT value FROM state WHERE kind=?1 AND id=?2",
                params![kind, id.as_slice()],
                |r| r.get(0),
            )
            .optional()?;
        row.map(|cipher| {
            let mut r = Fields(&cipher);
            open(&self.key, &r.fixed()?, &self.aad(kind, id), r.0)
        })
        .transpose()
    }
    fn write(
        &self,
        db: &Connection,
        kind: i64,
        id: &Address,
        value: &[u8],
        update: bool,
    ) -> Result<()> {
        let nonce = random()?;
        let cipher = seal(&self.key, &nonce, &self.aad(kind, id), value)?;
        let sql = if update {
            "UPDATE state SET value=?3 WHERE kind=?1 AND id=?2"
        } else {
            "INSERT INTO state(kind,id,value) VALUES(?1,?2,?3)"
        };
        let n = db.execute(
            sql,
            params![kind, id.as_slice(), [nonce.as_slice(), &cipher].concat()],
        )?;
        check(n == 1)
    }
    fn device(&self, db: &Connection) -> Result<Device> {
        let bytes = self
            .read(db, IDENTITY, &self.owner)?
            .ok_or(Error::MissingSession)?;
        let identity = decode(SecretKey::from_slice(&bytes))?;
        Ok(Device {
            address: self.owner,
            identity,
            contacts: BTreeMap::new(),
            slot: None,
        })
    }
    fn contact(&self, db: &Connection, peer: &Address) -> Result<Contact> {
        let bytes = self.read(db, CONTACT, peer)?.ok_or(Error::MissingSession)?;
        let mut r = Fields(&bytes);
        let fingerprint = r.fixed()?;
        let session = Session::load(self.owner, *peer, &mut r)?;
        r.finish()?;
        Ok(Contact {
            session,
            first: None,
            fingerprint,
        })
    }
    fn put(&self, db: &Connection, peer: &Address, contact: &Contact, update: bool) -> Result<()> {
        let mut out = Zeroizing::new(Vec::with_capacity(8192));
        out.extend_from_slice(&contact.fingerprint);
        contact.session.save(&mut out)?;
        self.write(db, CONTACT, peer, &out, update)
    }
    fn unused(&self, db: &Connection, peer: &Address) -> Result<()> {
        if self.read(db, CONTACT, peer)?.is_some() {
            return Err(Error::Spent);
        }
        Ok(())
    }
    fn save_inbox(
        &self,
        db: &Connection,
        peer: &Address,
        wire: &[u8],
        plain: &Received,
    ) -> Result<Address> {
        let digest = hash(&[b"inbox", peer, wire]);
        let id = decode(digest[..16].try_into())?;
        let entry = Zeroizing::new(
            [
                peer.as_slice(),
                &(plain.extension.len() as u16).to_be_bytes(),
                &plain.extension,
                &plain.text,
            ]
            .concat(),
        );
        self.write(db, INBOX, &id, &entry, false)?;
        Ok(id)
    }
}
impl From<rusqlite::Error> for Error {
    fn from(_: rusqlite::Error) -> Self {
        Self::Storage
    }
}

impl Mailbox {
    /// Never call create as a recovery path for a failed open. The storage key
    /// must come from the host keystore and must be independent of chat keys.
    pub fn create(path: &Path, owner: Address, key: Zeroizing<[u8; 32]>) -> Result<Self> {
        let db = Connection::open(path)?;
        let mut this = Self {
            db,
            binding: Binding { owner, key },
        };
        this.transaction(|binding,tx|{
            tx.execute_batch("CREATE TABLE state(kind INTEGER NOT NULL,id BLOB NOT NULL,value BLOB NOT NULL,PRIMARY KEY(kind,id)) WITHOUT ROWID;")?;
            let local=Device::new(owner);
            binding.write(tx,IDENTITY,&owner,&Zeroizing::new(local.identity.to_bytes())[..],false)
        })?;
        Ok(this)
    }
    pub fn open(path: &Path, owner: Address, key: Zeroizing<[u8; 32]>) -> Result<Self> {
        let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_WRITE)?;
        let binding = Binding { owner, key };
        binding.device(&db)?;
        Ok(Self { db, binding })
    }
    fn transaction<T>(&mut self, op: impl FnOnce(&Binding, &Connection) -> Result<T>) -> Result<T> {
        let tx = self
            .db
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let value = op(&self.binding, &tx)?;
        tx.commit()?;
        Ok(value)
    }
    pub fn identity_point(&self) -> Result<Vec<u8>> {
        Ok(self.binding.device(&self.db)?.identity_point())
    }
    pub fn issue(&mut self, issuer: &Issuer, expires: u64) -> Result<Vec<u8>> {
        self.transaction(|binding, tx| {
            if binding.read(tx, SLOT, &binding.owner)?.is_some() {
                return Err(Error::Spent);
            }
            let mut device = binding.device(tx)?;
            device.issue(issuer, expires)?;
            let slot = device.slot.take().ok_or(Error::MissingSession)?;
            let mut bytes = Zeroizing::new(Vec::with_capacity(RECORD + 16384));
            bytes.extend_from_slice(&slot.record);
            slot.secret.save(&mut bytes)?;
            binding.write(tx, SLOT, &binding.owner, &bytes, false)?;
            Ok(slot.record)
        })
    }
    /// The first outbox ID is local. Outbound records only leave this method
    /// after the unique contact and exact retry bytes commit together.
    pub fn start(&mut self, request: FirstSend<'_>) -> Result<Vec<u8>> {
        self.transaction(|binding, tx| {
            let FirstSend {
                peer,
                id,
                reply,
                trust,
                pin,
                now,
                text,
            } = request;
            binding.unused(tx, &peer)?;
            let mut device = binding.device(tx)?;
            let frame = device.start(peer, reply, trust, pin, now, text)?;
            binding.put(tx, &peer, &device.contacts[&peer], false)?;
            binding.write(tx, OUTBOX, &id, &frame, false)?;
            Ok(frame)
        })
    }
    /// Use a bounded local proof lookup. The writer lock covers the lookup.
    pub fn accept(
        &mut self,
        frame: &[u8],
        trust: &Trust,
        now: u64,
        lookup: impl FnOnce(Address) -> Result<Vec<u8>>,
    ) -> Result<(Address, Address)> {
        self.transaction(|binding, tx| {
            let mut device = binding.device(tx)?;
            let bytes = binding
                .read(tx, SLOT, &binding.owner)?
                .ok_or(Error::Spent)?;
            let mut r = Fields(&bytes);
            let record = r.bytes(RECORD)?.to_vec();
            let expires = u64::from_be_bytes(decode(record[16..24].try_into())?);
            let secret = Prekey::load(&mut r)?;
            r.finish()?;
            device.slot = Some(Slot {
                record,
                expires,
                secret,
            });
            let (peer, text) = device.accept(frame, trust, now, lookup)?;
            binding.unused(tx, &peer)?;
            binding.put(tx, &peer, &device.contacts[&peer], false)?;
            let inbox = binding.save_inbox(
                tx,
                &peer,
                frame,
                &Received {
                    text,
                    extension: vec![],
                },
            )?;
            check(
                tx.execute(
                    "DELETE FROM state WHERE kind=?1 AND id=?2",
                    params![SLOT, binding.owner.as_slice()],
                )? == 1,
            )?;
            Ok((peer, inbox))
        })
    }
    pub fn begin_refresh(&mut self, peer: Address) -> Result<()> {
        self.transaction(|binding, tx| {
            let mut contact = binding.contact(tx, &peer)?;
            contact.session.begin_refresh()?;
            binding.put(tx, &peer, &contact, true)
        })
    }
    pub fn send(
        &mut self,
        peer: Address,
        id: Address,
        text: &[u8],
        extension: &[u8],
    ) -> Result<Vec<u8>> {
        self.transaction(|binding, tx| {
            let mut contact = binding.contact(tx, &peer)?;
            let frame = contact.session.send(text, extension)?;
            binding.put(tx, &peer, &contact, true)?;
            binding.write(tx, OUTBOX, &id, &frame, false)?;
            Ok(frame)
        })
    }
    pub fn retry(&self, id: Address) -> Result<Vec<u8>> {
        Ok(self
            .binding
            .read(&self.db, OUTBOX, &id)?
            .ok_or(Error::MissingSession)?
            .to_vec())
    }
    pub fn receive(&mut self, peer: Address, frame: &[u8]) -> Result<Address> {
        self.transaction(|binding, tx| {
            let mut contact = binding.contact(tx, &peer)?;
            let data = contact.session.receive(frame)?;
            binding.put(tx, &peer, &contact, true)?;
            binding.save_inbox(tx, &peer, frame, &data)
        })
    }
    pub fn inbox(&self, id: Address) -> Result<(Address, Received)> {
        let bytes = self
            .binding
            .read(&self.db, INBOX, &id)?
            .ok_or(Error::MissingSession)?;
        let mut r = Fields(&bytes);
        let peer = r.fixed()?;
        let len = u16::from_be_bytes(r.fixed()?) as usize;
        let extension = r.bytes(len)?.to_vec();
        Ok((
            peer,
            Received {
                extension,
                text: r.0.to_vec(),
            },
        ))
    }
}

pub struct FirstSend<'a> {
    pub peer: Address,
    pub id: Address,
    pub reply: &'a [u8],
    pub trust: &'a Trust,
    pub pin: Option<&'a [u8; 64]>,
    pub now: u64,
    pub text: &'a [u8],
}
