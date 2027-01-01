//! One-use prekeys and private sender confirmation. Only an authenticated
//! first envelope can install a session or consume a prekey.
use super::*;
use crate::{
    auth::{KEY_BYTES, SIG_BYTES},
    exchange::{OFFER, Prekey, RESPONSE},
};
use p521::SecretKey;
use std::collections::BTreeMap;
use subtle::ConstantTimeEq;

pub const RECORD: usize = 16 + 8 + OFFER + KEY_BYTES + SIG_BYTES;
pub const FIRST_EXTRA: usize = 1 + 16 + 16 + RESPONSE + 16 + 16 + 16;
const PREFIX: usize = 1 + 16 + 16 + RESPONSE;
pub const LOOKUP_EXTRA: usize = 16 + RECORD + directory::PROOF + 16 + 67 + directory::PROOF;

struct Slot {
    secret: Prekey,
    record: Vec<u8>,
    expires: u64,
}
struct Contact {
    session: Session,
    first: Option<Vec<u8>>,
    fingerprint: [u8; 64],
}

/// Volatile, single-device repository. No implicit reenrollment. A persisted
/// application must make the initial receipt, prekey spend and inbox atomic.
pub struct Device {
    address: Address,
    identity: SecretKey,
    slot: Option<Slot>,
    contacts: BTreeMap<Address, Contact>,
}
fn subject(owner: &Address, body: &[u8]) -> Vec<u8> {
    [owner.as_slice(), body].concat()
}
fn initial_context(peer: &Address, record: &[u8], prefix: &[u8]) -> [u8; 64] {
    hash(&[b"first", peer, record, prefix])
}
fn confirm(
    shared: &Key,
    static_dh: &[u8],
    ctx: &[u8; 64],
    sender: &Address,
    point: &[u8],
    text: &[u8],
) -> Result<(Key, [u8; 16])> {
    let transcript = hash(&[b"sender", ctx, sender, point, text]);
    let material = Zeroizing::new([shared.as_slice(), static_dh].concat());
    let auth = derive(&material, &transcript, b"private confirmation")?;
    let tag = decode(seal(&auth, &[0; 12], &transcript, &[])?.try_into())?;
    Ok((derive(&material, &transcript, b"session root")?, tag))
}
impl Device {
    pub fn new(address: Address) -> Self {
        Self {
            address,
            identity: SecretKey::random(&mut OsRng),
            slot: None,
            contacts: BTreeMap::new(),
        }
    }
    pub fn identity_point(&self) -> Vec<u8> {
        exchange::public(&self.identity)
    }
    pub fn issue(&mut self, issuer: &Issuer, expires: u64) -> Result<&[u8]> {
        check(self.slot.is_none())?;
        let secret = Prekey::new()?;
        let mut record = [
            random::<16>()?.as_slice(),
            &expires.to_be_bytes(),
            &secret.offer()?,
        ]
        .concat();
        let cert = issuer.certify(&subject(&self.address, &record))?;
        record.extend(cert);
        check(record.len() == RECORD)?;
        Ok(&self
            .slot
            .insert(Slot {
                secret,
                record,
                expires,
            })
            .record)
    }

    pub fn session(&mut self, peer: &Address) -> Result<&mut Session> {
        self.contacts
            .get_mut(peer)
            .map(|c| &mut c.session)
            .ok_or(Error::MissingSession)
    }
    pub fn fingerprint(&self, peer: &Address) -> Option<&[u8; 64]> {
        self.contacts.get(peer).map(|c| &c.fingerprint)
    }
    pub fn retry_first(&self, peer: &Address) -> Option<&[u8]> {
        self.contacts.get(peer)?.first.as_deref()
    }

    /// First outbound contact. A retry returns the existing bytes through
    /// retry_first. If a pin is available, check it in addition to the proof.
    pub fn start(
        &mut self,
        peer: Address,
        reply: &[u8],
        trust: &Trust,
        pin: Option<&[u8; 64]>,
        now: u64,
        text: &[u8],
    ) -> Result<Vec<u8>> {
        if self.contacts.contains_key(&peer) {
            return Err(Error::Spent);
        }
        if text.len() > MAX_TEXT {
            return Err(Error::TooLarge);
        }
        check(peer != self.address)?;
        let record = trust.verify(0, &peer, reply, RECORD, now)?;
        let mut r = Fields(record);
        let slot = r.fixed::<16>()?;
        let expiry = u64::from_be_bytes(r.fixed()?);
        if expiry <= now {
            return Err(Error::Expired);
        }
        let offer = r.bytes(OFFER)?;
        let fingerprint = auth::verify(&subject(&peer, &record[..24 + OFFER]), r.0, pin)?;
        let (response, key) = exchange::respond(offer)?;
        let mut envelope = [&[5u8][..], &peer, &slot, &response].concat();
        let ctx = initial_context(&peer, record, &envelope);
        let static_dh = exchange::curve(&self.identity, &offer[1024..1091])?;
        let (root, tag) = confirm(
            &key,
            &static_dh,
            &ctx,
            &self.address,
            &self.identity_point(),
            text,
        )?;
        let plain = Zeroizing::new([self.address.as_slice(), &tag, text].concat());
        envelope.extend(seal(
            &derive(key.as_ref(), &ctx, b"first body")?,
            &[0; 12],
            &ctx,
            &plain,
        )?);
        check(envelope.len() == text.len() + FIRST_EXTRA)?;
        let session = Session::new(
            &root,
            hash(&[b"session", &ctx, &envelope]),
            self.address,
            peer,
            true,
        )?;
        self.contacts.insert(
            peer,
            Contact {
                session,
                first: Some(envelope.clone()),
                fingerprint,
            },
        );
        Ok(envelope)
    }

    /// The sender locator is available to lookup only after the outer tag
    /// passes. The message is released only after directory and sender checks.
    pub fn accept(
        &mut self,
        envelope: &[u8],
        trust: &Trust,
        now: u64,
        lookup: impl FnOnce(Address) -> Result<Vec<u8>>,
    ) -> Result<(Address, Vec<u8>)> {
        if !(FIRST_EXTRA..=FIRST_EXTRA + MAX_TEXT).contains(&envelope.len()) {
            return Err(Error::Malformed);
        }
        let slot = self.slot.as_ref().ok_or(Error::Spent)?;
        if slot.expires <= now {
            return Err(Error::Expired);
        }
        let mut r = Fields(envelope);
        check(
            r.bytes(1)? == [5]
                && r.fixed::<16>()? == self.address
                && r.bytes(16)? == &slot.record[..16],
        )?;
        let key = slot.secret.receive(r.bytes(RESPONSE)?)?;
        let ctx = initial_context(&self.address, &slot.record, &envelope[..PREFIX]);
        let plain = open(
            &derive(key.as_ref(), &ctx, b"first body")?,
            &[0; 12],
            &ctx,
            r.0,
        )?;
        let mut p = Fields(&plain);
        let peer = p.fixed()?;
        check(peer != self.address)?;
        if self.contacts.contains_key(&peer) {
            return Err(Error::Spent);
        }
        let tag = p.fixed::<16>()?;
        let reply = lookup(peer)?;
        let point = trust.verify(1, &peer, &reply, 67, now)?;
        let static_dh = exchange::curve(&slot.secret.curve, point)?;
        let (root, expected) = confirm(&key, &static_dh, &ctx, &peer, point, p.0)?;
        check(bool::from(expected.ct_eq(&tag)))?;
        let session = Session::new(
            &root,
            hash(&[b"session", &ctx, envelope]),
            self.address,
            peer,
            false,
        )?;
        self.contacts.insert(
            peer,
            Contact {
                session,
                first: None,
                fingerprint: hash(&[b"identity", point]),
            },
        );
        self.slot = None;
        Ok((peer, p.0.to_vec()))
    }
}

pub mod store;
