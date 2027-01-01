//! Ordered, opt-in hybrid refresh. Each half is 67 + 1568 = 3 * 545 bytes.
//! A one-byte part number and the fragment share the normal extension budget.
//! This requires reliable retransmission of the original frames.
use super::*;
use ml_kem::{
    Decapsulate, DecapsulationKey1024, Encapsulate, EncapsulationKey1024, Kem, KeyExport,
    MlKem1024, TryKeyInit,
};
use p521::SecretKey;

const PART: usize = 545;
const LAST: usize = 2;
pub(super) const COST: usize = 1 + PART;

pub(super) struct Proposal {
    ec: SecretKey,
    ml: DecapsulationKey1024,
    wire: Vec<u8>,
    sent: usize,
    reply: Vec<u8>,
}

#[derive(Default)]
pub(super) enum Refresh {
    #[default]
    Idle,
    Sending(Box<Proposal>),
    Collecting(Vec<u8>),
    Replying {
        wire: Vec<u8>,
        sent: usize,
        update: Key,
    },
}

fn mix(ec: &[u8], ml: &[u8], offer: &[u8], answer: &[u8]) -> Result<Key> {
    let secret = Zeroizing::new([ec, ml].concat());
    derive(
        &secret,
        &hash(&[b"refresh inputs", offer, answer]),
        b"P521 and ML-KEM-1024",
    )
}
fn answer(offer: &[u8]) -> Result<Refresh> {
    let ec = SecretKey::random(&mut OsRng);
    let dh = exchange::curve(&ec, &offer[..67])?;
    let ek = decode(EncapsulationKey1024::new_from_slice(&offer[67..]))?;
    let (ct, secret) = ek.encapsulate();
    let ml = Zeroizing::new(secret);
    let mut wire = exchange::public(&ec);
    wire.extend_from_slice(&ct);
    let update = mix(&dh, ml.as_slice(), offer, &wire)?;
    Ok(Refresh::Replying {
        wire,
        sent: 0,
        update,
    })
}
impl Proposal {
    fn new() -> Self {
        let ec = SecretKey::random(&mut OsRng);
        let (ml, ek) = MlKem1024::generate_keypair();
        let mut wire = exchange::public(&ec);
        wire.extend_from_slice(&ek.to_bytes());
        Self {
            ec,
            ml,
            wire,
            sent: 0,
            reply: vec![],
        }
    }
    fn finish(&self, reply: &[u8]) -> Result<Key> {
        let dh = exchange::curve(&self.ec, &reply[..67])?;
        let ml = Zeroizing::new(self.ml.decapsulate(&decode(reply[67..].try_into())?));
        mix(&dh, ml.as_slice(), &self.wire, reply)
    }
}
impl Session {
    pub fn epoch(&self) -> u32 {
        self.outbound.epoch
    }
    pub fn refreshing(&self) -> bool {
        !matches!(self.refresh, Refresh::Idle)
    }

    /// Only the initiator starts an update. Flush outstanding deliveries first.
    /// Three existing messages carry the proposal, then three existing replies
    /// carry the answer. No separate control packets or new setup allowance.
    pub fn begin_refresh(&mut self) -> Result<()> {
        check(self.initiator && !self.refreshing() && self.skipped.is_empty())?;
        self.epoch().checked_add(1).ok_or(Error::Exhausted)?;
        if self.outbound.index > u32::MAX - 3 || self.inbound.index > u32::MAX - 3 {
            return Err(Error::Exhausted);
        }
        self.refresh = Refresh::Sending(Box::new(Proposal::new()));
        Ok(())
    }

    fn next_epoch(&self, update: &Key, tx: u32, rx: u32) -> Result<Self> {
        let next = self.epoch().checked_add(1).ok_or(Error::Exhausted)?;
        let (a, b) = if self.initiator { (tx, rx) } else { (rx, tx) };
        let id = hash(&[
            b"new epoch",
            &self.id,
            &next.to_be_bytes(),
            &a.to_be_bytes(),
            &b.to_be_bytes(),
        ]);
        let root = derive(update.as_ref(), self.refresh_key.as_ref(), &id)?;
        let mut fresh = Session::new(&root, id, self.me, self.peer, self.initiator)?;
        fresh.inbound.epoch = next;
        fresh.outbound.epoch = next;
        fresh.outbound.previous = tx;
        fresh.inbound.previous = rx;
        Ok(fresh)
    }

    pub fn send(&mut self, text: &[u8], extension: &[u8]) -> Result<Vec<u8>> {
        let (wire, sent, kind) = match &self.refresh {
            Refresh::Idle => return self.seal_frame(text, extension, 1),
            Refresh::Sending(p) if p.sent <= LAST => (&p.wire, p.sent, 2),
            Refresh::Replying { wire, sent, .. } => (wire, *sent, 3),
            _ => return Err(Error::NotReady),
        };
        if extension.len() > MAX_EXTENSION - COST {
            return Err(Error::TooLarge);
        }
        let body = [
            &[sent as u8][..],
            &wire[sent * PART..(sent + 1) * PART],
            extension,
        ]
        .concat();
        let staged = match &self.refresh {
            Refresh::Replying { update, .. } if sent == LAST => Some(self.next_epoch(
                update,
                self.outbound.index.checked_add(1).ok_or(Error::Exhausted)?,
                self.inbound.index,
            )?),
            _ => None,
        };
        let record = self.seal_frame(text, &body, kind)?;
        if let Some(fresh) = staged {
            *self = fresh;
        } else {
            match &mut self.refresh {
                Refresh::Sending(p) => p.sent += 1,
                Refresh::Replying { sent, .. } => *sent += 1,
                _ => unreachable!(),
            }
        }
        Ok(record)
    }

    /// Called only after both tags pass and before installing the staged
    /// inbound chain. Rejection leaves all receive and fragment state intact.
    pub(super) fn process_part(
        &mut self,
        kind: u8,
        index: u32,
        data: &[u8],
    ) -> Result<Option<Self>> {
        if kind == 1 {
            check(
                matches!(&self.refresh, Refresh::Idle)
                    || matches!(&self.refresh,Refresh::Sending(p) if p.reply.is_empty()),
            )?;
            return Ok(None);
        }
        if index != self.inbound.index || !self.skipped.is_empty() {
            return Err(Error::NotReady);
        }
        check(data.len() >= COST)?;
        let fragment = &data[1..COST];
        let part = data[0] as usize;
        check(part <= LAST)?;
        match (kind, &self.refresh) {
            (2, Refresh::Idle) if !self.initiator && part == 0 => {
                self.epoch().checked_add(1).ok_or(Error::Exhausted)?;
                if self.outbound.index > u32::MAX - 3 || self.inbound.index > u32::MAX - 3 {
                    return Err(Error::Exhausted);
                }
                self.refresh = Refresh::Collecting(fragment.to_vec());
            }
            (2, Refresh::Collecting(parts)) if part * PART == parts.len() => {
                let offer = [parts.as_slice(), fragment].concat();
                self.refresh = if part == LAST {
                    answer(&offer)?
                } else {
                    Refresh::Collecting(offer)
                };
            }
            (3, Refresh::Sending(p)) if p.sent == 3 && part * PART == p.reply.len() => {
                if part == LAST {
                    let reply = [p.reply.as_slice(), fragment].concat();
                    let update = p.finish(&reply)?;
                    return Ok(Some(self.next_epoch(
                        &update,
                        self.outbound.index,
                        index + 1,
                    )?));
                }
                if let Refresh::Sending(p) = &mut self.refresh {
                    p.reply.extend_from_slice(fragment);
                }
            }
            _ => return Err(Error::NotReady),
        }
        Ok(None)
    }
}
impl Refresh {
    pub(super) fn save(&self, out: &mut Vec<u8>) -> Result<()> {
        match self {
            Self::Idle => out.push(0),
            Self::Sending(p) => {
                out.extend_from_slice(&[1, p.sent as u8, (p.reply.len() / PART) as u8]);
                out.extend_from_slice(&Zeroizing::new(p.ec.to_bytes())[..]);
                let seed = Zeroizing::new(p.ml.to_seed().ok_or(Error::Provider)?);
                out.extend_from_slice(&seed[..]);
                out.extend_from_slice(&p.reply);
            }
            Self::Collecting(offer) => {
                out.extend_from_slice(&[2, (offer.len() / PART) as u8]);
                out.extend_from_slice(offer);
            }
            Self::Replying { wire, sent, update } => {
                out.extend_from_slice(&[3, *sent as u8]);
                out.extend_from_slice(wire);
                out.extend_from_slice(update.as_ref());
            }
        }
        Ok(())
    }
    pub(super) fn load(r: &mut Fields<'_>, initiator: bool) -> Result<Self> {
        match r.bytes(1)?[0] {
            0 => Ok(Self::Idle),
            1 if initiator => {
                let sent = r.bytes(1)?[0] as usize;
                let parts = r.bytes(1)?[0] as usize;
                check(sent <= 3 && parts <= 2 && (sent == 3 || parts == 0))?;
                let ec = decode(SecretKey::from_slice(r.bytes(66)?))?;
                let ml = DecapsulationKey1024::from_seed(decode(r.bytes(64)?.try_into())?);
                let mut wire = exchange::public(&ec);
                wire.extend_from_slice(&ml.encapsulation_key().to_bytes());
                let reply = r.bytes(parts * PART)?.to_vec();
                Ok(Self::Sending(Box::new(Proposal {
                    ec,
                    ml,
                    wire,
                    sent,
                    reply,
                })))
            }
            2 if !initiator => {
                let parts = r.bytes(1)?[0] as usize;
                check((1..=2).contains(&parts))?;
                Ok(Self::Collecting(r.bytes(parts * PART)?.to_vec()))
            }
            3 if !initiator => {
                let sent = r.bytes(1)?[0] as usize;
                check(sent <= 2)?;
                Ok(Self::Replying {
                    wire: r.bytes(3 * PART)?.to_vec(),
                    sent,
                    update: Zeroizing::new(r.fixed()?),
                })
            }
            _ => Err(Error::Malformed),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn two_epochs_of_encrypted_hybrid_fragments() {
        let root = Zeroizing::new([87; 32]);
        let mut a = Session::new(&root, [1; 64], [1; 16], [2; 16], true).unwrap();
        let mut b = Session::new(&root, [1; 64], [2; 16], [1; 16], false).unwrap();
        assert!(b.begin_refresh().is_err());
        for epoch in 1..=2 {
            a.begin_refresh().unwrap();
            assert!(a.begin_refresh().is_err());
            assert_eq!(a.send(b"x", &[0; 179]), Err(Error::TooLarge));
            let frames = (0..3)
                .map(|_| a.send(b"196", &[1; 178]).unwrap())
                .collect::<Vec<_>>();
            assert_eq!(a.send(b"extra", &[]), Err(Error::NotReady));
            assert!(b.receive(&frames[1]).is_err());
            for f in &frames {
                assert_eq!(f.len(), 803);
                let msg = b.receive(f).unwrap();
                assert_eq!(msg.extension, [1; 178]);
                assert_eq!(msg.text, b"196");
            }
            for _ in 0..3 {
                let f = b.send(b"ok", &[]).unwrap();
                let mut corrupt = f.clone();
                corrupt[64] ^= 1;
                assert!(a.receive(&corrupt).is_err());
                let reply = a.receive(&f).unwrap();
                assert_eq!(reply.text, b"ok");
                assert!(reply.extension.is_empty());
            }
            assert_eq!((a.epoch(), b.epoch()), (epoch, epoch));
            assert!(!a.refreshing() && !b.refreshing());
            assert!(b.receive(&frames[0]).is_err());
            let msg = a.send(b"new epoch", &[]).unwrap();
            assert_eq!(b.receive(&msg).unwrap().text, b"new epoch");
        }
    }
}
