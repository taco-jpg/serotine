//! Native, experimental one-device Serotine v5. No v4 imports, negotiation,
//! network I/O, automatic migration or production credentials.
#![forbid(unsafe_code)]
mod auth;
mod exchange;

use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use hkdf::Hkdf;
use rand_core::{OsRng, RngCore};
use sha2::{Digest, Sha512};
use zeroize::Zeroizing;

pub type Address = [u8; 16];
type Key = Zeroizing<[u8; 32]>;
const DOMAIN: &[u8] = b"Serotine/v5/native-experiment/1";
pub const MAX_TEXT: usize = 48_000;
pub const MAX_EXTRA: usize = 800;
pub const OVERHEAD: usize = 76;
pub const MAX_EXTENSION: usize = MAX_EXTRA - OVERHEAD;

#[derive(Debug, PartialEq, Eq)]
pub enum Error {
    Malformed,
    Rejected,
    Provider,
    Storage,
    Expired,
    Spent,
    TooLarge,
    MissingSession,
    NotReady,
    Replay,
    TooFar,
    Exhausted,
}
pub type Result<T> = std::result::Result<T, Error>;

fn check(b: bool) -> Result<()> {
    b.then_some(()).ok_or(Error::Rejected)
}
fn provider<T, E>(r: std::result::Result<T, E>) -> Result<T> {
    r.map_err(|_| Error::Provider)
}
fn decode<T, E>(r: std::result::Result<T, E>) -> Result<T> {
    r.map_err(|_| Error::Malformed)
}
fn random<const N: usize>() -> Result<[u8; N]> {
    let mut b = [0; N];
    provider(OsRng.try_fill_bytes(&mut b))?;
    Ok(b)
}
fn hash(fields: &[&[u8]]) -> [u8; 64] {
    let mut h = Sha512::new();
    h.update(DOMAIN);
    for field in fields {
        h.update((field.len() as u64).to_be_bytes());
        h.update(field);
    }
    h.finalize().into()
}
fn derive(ikm: &[u8], salt: &[u8], label: &[u8]) -> Result<Key> {
    let mut key = Zeroizing::new([0; 32]);
    provider(
        Hkdf::<Sha512>::new(Some(salt), ikm).expand_multi_info(&[DOMAIN, label], key.as_mut()),
    )?;
    Ok(key)
}
fn seal(key: &Key, nonce: &[u8; 12], aad: &[u8], text: &[u8]) -> Result<Vec<u8>> {
    provider(
        Aes256GcmSiv::new(key.as_ref().into())
            .encrypt(Nonce::from_slice(nonce), Payload { msg: text, aad }),
    )
}
fn open(key: &Key, nonce: &[u8; 12], aad: &[u8], ct: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    Aes256GcmSiv::new(key.as_ref().into())
        .decrypt(Nonce::from_slice(nonce), Payload { msg: ct, aad })
        .map(Zeroizing::new)
        .map_err(|_| Error::Rejected)
}
/// All decoders call finish. Missing fields and trailing bytes are errors.
struct Fields<'a>(&'a [u8]);
impl<'a> Fields<'a> {
    fn bytes(&mut self, len: usize) -> Result<&'a [u8]> {
        let (out, tail) = self.0.split_at_checked(len).ok_or(Error::Malformed)?;
        self.0 = tail;
        Ok(out)
    }
    fn fixed<const N: usize>(&mut self) -> Result<[u8; N]> {
        decode(self.bytes(N)?.try_into())
    }
    fn finish(self) -> Result<()> {
        if self.0.is_empty() {
            Ok(())
        } else {
            Err(Error::Malformed)
        }
    }
}
mod contact;
mod directory;
mod session;
pub use auth::Issuer;
pub use contact::{Device, FIRST_EXTRA, LOOKUP_EXTRA};
pub use directory::{PairDirectory, Trust};
pub use session::{Received, Session};
#[cfg(test)]
mod tests;

pub use contact::store::{FirstSend, Mailbox};
