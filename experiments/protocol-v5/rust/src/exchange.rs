//! Fixed-width suite. HQC-5 here means the 7,237/14,421 byte encoding.
//! A different draft or parameter set needs a different protocol identifier.
use super::*;
use OQSNativeDomain::{KeyEncapsulating, RandomGenerating};
use OQSNativeEntities::KeyPair;
use OQSNativeHQC::HQC;
use ml_kem::{
    Decapsulate, DecapsulationKey1024, Encapsulate, EncapsulationKey1024, Kem, KeyExport,
    MlKem1024, TryKeyInit,
};
use openssl::{
    bn::BigNum,
    derive::Deriver,
    dh::Dh,
    pkey::{PKey, Private},
};
use p521::{PublicKey, SecretKey, ecdh::diffie_hellman, elliptic_curve::sec1::ToEncodedPoint};

const GROUP: &[u8] = include_bytes!("ffdhe8192.params");
pub const OFFER: usize = 1024 + 67 + 1568 + 7237;
pub const RESPONSE: usize = 1024 + 67 + 1568 + 14421;

struct Random;
impl RandomGenerating for Random {
    fn fillRandomBytes(&mut self, bytes: &mut [u8]) {
        OsRng.fill_bytes(bytes)
    }
}

fn dh() -> Result<PKey<Private>> {
    provider(PKey::from_dh(provider(
        provider(Dh::params_from_pem(GROUP))?.generate_key(),
    )?))
}
fn finite(local: &PKey<Private>, remote: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    let peer = decode(
        provider(Dh::params_from_pem(GROUP))?.set_public_key(decode(BigNum::from_slice(remote))?),
    )?;
    let peer = decode(PKey::from_dh(peer))?;
    let mut agreement = provider(Deriver::new(local))?;
    // OpenSSL 3 performs public-key validation against the fixed group.
    decode(agreement.set_peer_ex(&peer, true))?;
    let raw = Zeroizing::new(decode(agreement.derive_to_vec())?);
    check(!raw.is_empty() && raw.len() <= 1024)?;
    let mut fixed = Zeroizing::new(vec![0; 1024]);
    fixed[1024 - raw.len()..].copy_from_slice(&raw);
    Ok(fixed)
}
pub fn public(key: &SecretKey) -> Vec<u8> {
    key.public_key().to_encoded_point(true).as_bytes().to_vec()
}
pub fn curve(local: &SecretKey, remote: &[u8]) -> Result<Zeroizing<Vec<u8>>> {
    check(remote.len() == 67)?;
    let point = decode(PublicKey::from_sec1_bytes(remote))?;
    let shared = diffie_hellman(local.to_nonzero_scalar(), point.as_affine());
    Ok(Zeroizing::new(shared.raw_secret_bytes().to_vec()))
}
fn combined(
    f: &[u8],
    e: &[u8],
    ml: &[u8],
    hq: &[u8],
    offer: &[u8],
    response: &[u8],
) -> Result<Key> {
    let mut ikm = Zeroizing::new(Vec::with_capacity(1200));
    for part in [f, e, ml, hq] {
        check(!part.is_empty())?;
        ikm.extend_from_slice(&(part.len() as u32).to_be_bytes());
        ikm.extend_from_slice(part);
    }
    derive(
        &ikm,
        &hash(&[b"shares", offer, response]),
        b"four exchanges",
    )
}

pub(super) struct Prekey {
    ff: PKey<Private>,
    pub curve: SecretKey,
    ml: DecapsulationKey1024,
    hq: KeyPair,
}
impl Prekey {
    pub fn new() -> Result<Self> {
        Ok(Self {
            ff: dh()?,
            curve: SecretKey::random(&mut OsRng),
            ml: MlKem1024::generate_keypair().0,
            hq: provider(HQC::hqc5.generateKeyPair(&mut Random))?,
        })
    }
    pub fn offer(&self) -> Result<Vec<u8>> {
        let mut out = provider(provider(self.ff.dh())?.public_key().to_vec_padded(1024))?;
        out.extend(public(&self.curve));
        out.extend_from_slice(&self.ml.encapsulation_key().to_bytes());
        out.extend_from_slice(&self.hq.publicKey);
        check(out.len() == OFFER)?;
        Ok(out)
    }
    pub fn receive(&self, response: &[u8]) -> Result<Key> {
        let mut packet = Fields(response);
        let f = finite(&self.ff, packet.bytes(1024)?)?;
        let ec = curve(&self.curve, packet.bytes(67)?)?;
        let ml = Zeroizing::new(
            self.ml
                .decapsulate(&decode(packet.bytes(1568)?.try_into())?),
        );
        let hq = decode(HQC::hqc5.decapsulate(packet.bytes(14421)?, self.hq.secretKey.bytes()))?;
        packet.finish()?;
        combined(&f, &ec, ml.as_slice(), hq.bytes(), &self.offer()?, response)
    }
}
pub(super) fn respond(offer: &[u8]) -> Result<(Vec<u8>, Key)> {
    let mut input = Fields(offer);
    let ff = dh()?;
    let f = finite(&ff, input.bytes(1024)?)?;
    let ephemeral = SecretKey::random(&mut OsRng);
    let ec = curve(&ephemeral, input.bytes(67)?)?;
    let remote = decode(EncapsulationKey1024::new_from_slice(input.bytes(1568)?))?;
    let (ct, secret) = remote.encapsulate();
    let ml = Zeroizing::new(secret);
    let hq = decode(HQC::hqc5.encapsulate(input.bytes(7237)?, &mut Random))?;
    input.finish()?;
    let mut response = provider(provider(ff.dh())?.public_key().to_vec_padded(1024))?;
    response.extend(public(&ephemeral));
    response.extend_from_slice(&ct);
    response.extend_from_slice(&hq.ciphertext);
    check(response.len() == RESPONSE)?;
    let key = combined(
        &f,
        &ec,
        ml.as_slice(),
        hq.sharedSecret.bytes(),
        offer,
        &response,
    )?;
    Ok((response, key))
}

// Private, authenticated local state only. No export to the wire or a backup.
impl Prekey {
    pub(crate) fn save(&self, out: &mut Vec<u8>) -> Result<()> {
        let ff = Zeroizing::new(provider(self.ff.private_key_to_pkcs8())?);
        out.extend_from_slice(&decode(u16::try_from(ff.len()))?.to_be_bytes());
        out.extend_from_slice(&ff);
        out.extend_from_slice(&Zeroizing::new(self.curve.to_bytes())[..]);
        let seed = Zeroizing::new(self.ml.to_seed().ok_or(Error::Provider)?);
        out.extend_from_slice(&seed[..]);
        out.extend_from_slice(self.hq.secretKey.bytes());
        Ok(())
    }
    pub(crate) fn load(fields: &mut Fields<'_>) -> Result<Self> {
        let n = u16::from_be_bytes(fields.fixed()?) as usize;
        let ff = decode(PKey::private_key_from_pkcs8(fields.bytes(n)?))?;
        let curve = decode(SecretKey::from_slice(fields.bytes(66)?))?;
        let ml = DecapsulationKey1024::from_seed(decode(fields.bytes(64)?.try_into())?);
        let secret = fields.bytes(7333)?;
        let hq = KeyPair {
            publicKey: secret[..7237].to_vec(),
            secretKey: OQSNativeEntities::SecretBytes::new(secret.to_vec()),
        };
        Ok(Self { ff, curve, ml, hq })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn full_exchange() {
        let keys = Prekey::new().unwrap();
        let offer = keys.offer().unwrap();
        assert_eq!(offer.len(), 9896);
        let (reply, k) = respond(&offer).unwrap();
        assert_eq!(reply.len(), 17080);
        assert_eq!(k, keys.receive(&reply).unwrap());
    }
}
