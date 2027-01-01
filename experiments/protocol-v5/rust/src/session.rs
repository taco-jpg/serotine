//! Authenticated binary records for an established one-device session.
use super::*;
mod refresh;
use hmac::{Hmac, Mac};
use refresh::Refresh;
use std::collections::BTreeMap;

const MAX_SKIP: usize = 128;
const HEADER_SIZE: usize = 15;
const PREFIX: usize = 1 + 16 + 12;
const BODY: usize = PREFIX + HEADER_SIZE + 16;
const _: () = assert!(BODY + 16 == OVERHEAD);

struct Direction {
    header: Key,
    chain: Key,
    index: u32,
    epoch: u32,
    previous: u32,
}
impl Direction {
    fn new(root: &Key, id: &[u8; 64], label: &[u8]) -> Result<Self> {
        let seed = derive(root.as_ref(), id, label)?;
        Ok(Self {
            header: derive(seed.as_ref(), id, b"header")?,
            chain: derive(seed.as_ref(), id, b"chain")?,
            index: 0,
            epoch: 0,
            previous: 0,
        })
    }
}
fn step(chain: &Key, label: u8) -> Key {
    let mut h = <Hmac<Sha512> as Mac>::new_from_slice(chain.as_ref()).expect("HMAC key length");
    h.update(DOMAIN);
    h.update(&[label]);
    let mut output = Zeroizing::new(h.finalize().into_bytes());
    let mut key = Zeroizing::new([0; 32]);
    key.copy_from_slice(&output[..32]);
    output.fill(0);
    key
}

pub struct Received {
    pub text: Vec<u8>,
    pub extension: Vec<u8>,
}
pub struct Session {
    refresh: Refresh,
    initiator: bool,
    refresh_key: Key,
    id: [u8; 64],
    me: Address,
    peer: Address,
    outbound: Direction,
    inbound: Direction,
    skipped: BTreeMap<u32, Key>,
}
impl Session {
    pub(super) fn new(
        root: &Key,
        id: [u8; 64],
        me: Address,
        peer: Address,
        initiator: bool,
    ) -> Result<Self> {
        let forward = Direction::new(root, &id, b"initiator to receiver")?;
        let reverse = Direction::new(root, &id, b"receiver to initiator")?;
        let (outbound, inbound) = if initiator {
            (forward, reverse)
        } else {
            (reverse, forward)
        };
        Ok(Self {
            refresh: Refresh::Idle,
            initiator,
            refresh_key: derive(root.as_ref(), &id, b"refresh chain")?,
            id,
            me,
            peer,
            outbound,
            inbound,
            skipped: BTreeMap::new(),
        })
    }

    /// One binary application record per send. Extensions are encrypted with
    /// the message. No multipart overrun, automatic rekey, or second setup.
    fn seal_frame(&mut self, text: &[u8], extension: &[u8], kind: u8) -> Result<Vec<u8>> {
        if extension.len() > MAX_EXTENSION || text.len() > MAX_TEXT {
            return Err(Error::TooLarge);
        }
        let dir = &mut self.outbound;
        let next = dir.index.checked_add(1).ok_or(Error::Exhausted)?;
        let nonce = random::<12>()?;
        let mut record = [&[5u8][..], &self.peer, &nonce].concat();
        let header = [
            dir.epoch.to_be_bytes().as_slice(),
            &dir.index.to_be_bytes(),
            &dir.previous.to_be_bytes(),
            &(extension.len() as u16).to_be_bytes(),
            &[kind],
        ]
        .concat();
        let aad = hash(&[b"header", &self.id, &record]);
        record.extend(seal(&dir.header, &nonce, &aad, &header)?);
        let aad = hash(&[b"body", &self.id, &record]);
        let plain = Zeroizing::new([extension, text].concat());
        // Exactly one body per derived key. The header uses a separate
        // direction key and an independently sampled transmitted nonce.
        record.extend(seal(&step(&dir.chain, 1), &[0; 12], &aad, &plain)?);
        check(record.len() == OVERHEAD + extension.len() + text.len())?;
        dir.chain = step(&dir.chain, 2);
        dir.index = next;
        Ok(record)
    }

    /// Authentication precedes every state mutation, including removal of a
    /// skipped key. A failed delivery can be retried with the authentic bytes.
    pub fn receive(&mut self, record: &[u8]) -> Result<Received> {
        if !(OVERHEAD..=MAX_TEXT + MAX_EXTRA).contains(&record.len()) {
            return Err(Error::Malformed);
        }
        let mut r = Fields(record);
        check(r.bytes(1)? == [5] && r.fixed::<16>()? == self.me)?;
        let nonce = r.fixed()?;
        let dir = &mut self.inbound;
        let aad = hash(&[b"header", &self.id, &record[..PREFIX]]);
        let header = open(&dir.header, &nonce, &aad, r.bytes(HEADER_SIZE + 16)?)?;
        let mut h = Fields(&header);
        let epoch = u32::from_be_bytes(h.fixed()?);
        let index = u32::from_be_bytes(h.fixed()?);
        let previous = u32::from_be_bytes(h.fixed()?);
        let len = u16::from_be_bytes(h.fixed()?) as usize;
        let kind = h.bytes(1)?[0];
        check((1..=3).contains(&kind) && dir.epoch == epoch && dir.previous == previous)?;
        h.finish()?;
        if len > MAX_EXTENSION
            || record.len() < OVERHEAD + len
            || record.len() - OVERHEAD - len > MAX_TEXT
        {
            return Err(Error::TooLarge);
        }
        let next = index.checked_add(1).ok_or(Error::Exhausted)?;
        let aad = hash(&[b"body", &self.id, &record[..BODY]]);
        let plain = if index < dir.index {
            let key = self.skipped.get(&index).ok_or(Error::Replay)?;
            let text = open(key, &[0; 12], &aad, r.0)?;
            self.process_part(kind, index, &text[..len])?;
            self.skipped.remove(&index);
            text
        } else {
            let gap = (index - dir.index) as usize;
            if gap > MAX_SKIP - self.skipped.len() {
                return Err(Error::TooFar);
            }
            let mut pending = Vec::with_capacity(gap);
            let mut chain = dir.chain.clone();
            for n in dir.index..index {
                pending.push((n, step(&chain, 1)));
                chain = step(&chain, 2);
            }
            let text = open(&step(&chain, 1), &[0; 12], &aad, r.0)?;
            if let Some(fresh) = self.process_part(kind, index, &text[..len])? {
                *self = fresh;
            } else {
                self.skipped.extend(pending);
                self.inbound.chain = step(&chain, 2);
                self.inbound.index = next;
            }
            text
        };
        Ok(Received {
            text: plain[len..].to_vec(),
            extension: plain[if kind == 1 { 0 } else { refresh::COST }..len].to_vec(),
        })
    }
}

impl Direction {
    fn save(&self, out: &mut Vec<u8>) {
        out.extend_from_slice(self.header.as_ref());
        out.extend_from_slice(self.chain.as_ref());
        for counter in [self.index, self.epoch, self.previous] {
            out.extend_from_slice(&counter.to_be_bytes());
        }
    }
    fn load(r: &mut Fields<'_>) -> Result<Self> {
        Ok(Self {
            header: Zeroizing::new(r.fixed()?),
            chain: Zeroizing::new(r.fixed()?),
            index: u32::from_be_bytes(r.fixed()?),
            epoch: u32::from_be_bytes(r.fixed()?),
            previous: u32::from_be_bytes(r.fixed()?),
        })
    }
}
impl Session {
    pub(crate) fn save(&self, out: &mut Vec<u8>) -> Result<()> {
        out.extend_from_slice(&self.id);
        out.push(self.initiator as u8);
        out.extend_from_slice(self.refresh_key.as_ref());
        self.outbound.save(out);
        self.inbound.save(out);
        out.push(self.skipped.len() as u8);
        for (index, key) in &self.skipped {
            out.extend_from_slice(&index.to_be_bytes());
            out.extend_from_slice(key.as_ref());
        }
        self.refresh.save(out)
    }
    pub(crate) fn load(me: Address, peer: Address, r: &mut Fields<'_>) -> Result<Self> {
        let id = r.fixed()?;
        let flag = r.bytes(1)?[0];
        check(flag <= 1 && me != peer)?;
        let initiator = flag != 0;
        let refresh_key = Zeroizing::new(r.fixed()?);
        let outbound = Direction::load(r)?;
        let inbound = Direction::load(r)?;
        check(outbound.epoch == inbound.epoch)?;
        let count = r.bytes(1)?[0] as usize;
        check(count <= MAX_SKIP)?;
        let mut skipped = BTreeMap::new();
        for _ in 0..count {
            let idx = u32::from_be_bytes(r.fixed()?);
            check(
                idx < inbound.index && skipped.insert(idx, Zeroizing::new(r.fixed()?)).is_none(),
            )?;
        }
        let refresh = Refresh::load(r, initiator)?;
        Ok(Self {
            me,
            peer,
            id,
            initiator,
            refresh_key,
            outbound,
            inbound,
            skipped,
            refresh,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pair() -> (Session, Session) {
        let root = Zeroizing::new([3; 32]);
        (
            Session::new(&root, [5; 64], [1; 16], [2; 16], true).unwrap(),
            Session::new(&root, [5; 64], [2; 16], [1; 16], false).unwrap(),
        )
    }
    #[test]
    fn exact_budget_and_failure_atomicity() {
        let (mut a, mut b) = pair();
        assert_eq!(a.send(b"196", &[0; 725]), Err(Error::TooLarge));
        let first = a.send(b"196", &[]).unwrap();
        assert_eq!(first.len(), 79);
        let second = a.send(b"xyz", &[7; 724]).unwrap();
        assert_eq!(second.len(), 803);
        for pos in [0, 1, 17, 29, 43, 59, 60, 784, 802] {
            let mut bad = second.clone();
            bad[pos] ^= 1;
            assert!(b.receive(&bad).is_err());
            assert_eq!(b.inbound.index, 0);
            assert!(b.skipped.is_empty());
        }
        let data = b.receive(&second).unwrap();
        assert_eq!(data.extension, [7; 724]);
        assert_eq!(data.text, b"xyz");
        let mut broken = first.clone();
        broken[60] ^= 1;
        assert!(b.receive(&broken).is_err());
        assert_eq!(b.receive(&first).unwrap().text, b"196");
        assert!(matches!(b.receive(&first), Err(Error::Replay)));
        assert!(a.receive(&first).is_err());
        assert_eq!(a.receive(&b.send(b"ok", &[]).unwrap()).unwrap().text, b"ok");
    }
    #[test]
    fn gap_and_counter_limits() {
        let (mut a, mut b) = pair();
        let frames = (0..=MAX_SKIP + 1)
            .map(|_| a.send(b"x", &[]).unwrap())
            .collect::<Vec<_>>();
        assert!(matches!(
            b.receive(&frames[MAX_SKIP + 1]),
            Err(Error::TooFar)
        ));
        b.receive(&frames[MAX_SKIP]).unwrap();
        assert_eq!(b.skipped.len(), MAX_SKIP);
        for frame in &frames[..MAX_SKIP] {
            b.receive(frame).unwrap();
        }
        assert!(b.skipped.is_empty());
        a.outbound.index = u32::MAX;
        assert_eq!(a.send(b"x", &[]), Err(Error::Exhausted));
    }
}
