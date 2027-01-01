//! Signed snapshot inclusion proofs. A trusted directory can still equivocate.
//! This module supplies neither consistency proofs nor private lookups.
use super::*;
use openssl::{
    pkey::{Id, PKey, Private},
    sign::{Signer, Verifier},
};
use sha2::Sha256;

const HEIGHT: usize = 20;
const SIZE: u64 = 1 << HEIGHT;
pub const PROOF: usize = 32 * HEIGHT + 4 + 8 + 8 + 32 + 64;
const MAX_AGE: u64 = 300;
type Node = [u8; 32];
fn branch(left: &Node, right: &Node) -> Node {
    Sha256::new()
        .chain_update([1])
        .chain_update(left)
        .chain_update(right)
        .finalize()
        .into()
}
fn leaf(kind: u8, subject: &Address, body: &[u8]) -> Node {
    Sha256::new()
        .chain_update([0])
        .chain_update(DOMAIN)
        .chain_update([kind])
        .chain_update(subject)
        .chain_update(body)
        .finalize()
        .into()
}
fn checkpoint(root: &Node, issued: u64) -> Vec<u8> {
    [SIZE.to_be_bytes().as_slice(), &issued.to_be_bytes(), root].concat()
}

/// Obtain this key outside the reply it verifies. The minimum checkpoint time
/// is local policy. Supplying an older snapshot than this must fail.
pub struct Trust {
    pub directory: [u8; 32],
    pub earliest: u64,
}
impl Trust {
    pub(super) fn verify<'a>(
        &self,
        kind: u8,
        subject: &Address,
        reply: &'a [u8],
        len: usize,
        now: u64,
    ) -> Result<&'a [u8]> {
        let mut r = Fields(reply);
        let body = r.bytes(len)?;
        let index = u32::from_be_bytes(r.fixed()?);
        check((index as u64) < SIZE)?;
        let mut root = leaf(kind, subject, body);
        for bit in 0..HEIGHT {
            let sibling = r.fixed()?;
            root = if index & (1 << bit) == 0 {
                branch(&root, &sibling)
            } else {
                branch(&sibling, &root)
            };
        }
        let size = u64::from_be_bytes(r.fixed()?);
        let issued = u64::from_be_bytes(r.fixed()?);
        check(size == SIZE && r.fixed::<32>()? == root)?;
        if issued < self.earliest || issued > now || now - issued > MAX_AGE {
            return Err(Error::Expired);
        }
        let signed = hash(&[b"checkpoint", &checkpoint(&root, issued)]);
        let key = decode(PKey::public_key_from_raw_bytes(
            &self.directory,
            Id::ED25519,
        ))?;
        let mut verifier = provider(Verifier::new_without_digest(&key))?;
        check(decode(verifier.verify_oneshot(r.bytes(64)?, &signed))?)?;
        r.finish()?;
        Ok(body)
    }
}

/// Small local directory for two actual public records at positions 0 and 1.
/// The other 2^20 - 2 leaves are empty. No sender or recipient secrets enter
/// the directory. It is suitable for a local integration test, not deployment.
pub struct PairDirectory(PKey<Private>);
impl PairDirectory {
    pub fn new() -> Result<Self> {
        Ok(Self(provider(PKey::generate_ed25519())?))
    }
    pub fn public_key(&self) -> Result<[u8; 32]> {
        decode(provider(self.0.raw_public_key())?.try_into())
    }
    pub fn snapshot(
        &self,
        recipient: &Address,
        offer: &[u8],
        sender: &Address,
        identity: &[u8],
        now: u64,
    ) -> Result<(Vec<u8>, Vec<u8>)> {
        check(
            sender != recipient && identity.len() == 67 && offer.len() == crate::contact::RECORD,
        )?;
        let a = leaf(0, recipient, offer);
        let b = leaf(1, sender, identity);
        let mut root = branch(&a, &b);
        let mut empty: Node = Sha256::digest([2]).into();
        let mut path = Vec::new();
        for _ in 1..HEIGHT {
            empty = branch(&empty, &empty);
            path.extend_from_slice(&empty);
            root = branch(&root, &empty);
        }
        let cp = checkpoint(&root, now);
        let mut signer = provider(Signer::new_without_digest(&self.0))?;
        let signature = provider(signer.sign_oneshot_to_vec(&hash(&[b"checkpoint", &cp])))?;
        let reply = |record: &[u8], index: u32, sibling: &Node| {
            [
                record,
                &index.to_be_bytes(),
                sibling,
                &path,
                &cp,
                &signature,
            ]
            .concat()
        };
        Ok((reply(offer, 0, &b), reply(identity, 1, &a)))
    }
}
