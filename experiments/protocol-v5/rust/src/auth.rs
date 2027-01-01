//! A prekey must pass every signature check. The directory separately
//! authenticates the subject and verification keys before any expensive work.
use super::*;
use openssl::{
    bn::BigNum,
    hash::MessageDigest,
    pkey::{PKey, Private},
    rsa::{Padding, Rsa},
    sign::{RsaPssSaltlen, Signer as PssSigner, Verifier as PssVerifier},
};
use pq_mayo::{KeyPair, Mayo5};
use quadric_mqom::{self as mqom, Params};
use signature::{Keypair, RandomizedSigner, Signer, Verifier};
use slh_dsa::Sha2_256s;
use sqisign_rs::Level5;

const RSA: usize = 1920;
const MQ: Params = Params::L5_GF2_SHORTER_OT;
pub const KEY_BYTES: usize = RSA + 64 + 169 + 5554 + 104;
pub const SIG_BYTES: usize = RSA + 29792 + 406 + 964 + 10804;

/// Issuer keys stay on the recipient's device. Generating the RSA key is
/// deliberately independent of each prekey and every chat message.
pub struct Issuer {
    rsa: PKey<Private>,
    slh: slh_dsa::SigningKey<Sha2_256s>,
    sqi: sqisign_rs::SigningKey<Level5>,
    mayo: KeyPair<Mayo5>,
    mqom: mqom::KeyPair,
    keys: Vec<u8>,
}

impl Issuer {
    pub fn generate() -> Result<Self> {
        Self::with_rsa(provider(Rsa::generate(15360))?)
    }
    pub(super) fn with_rsa(rsa: Rsa<Private>) -> Result<Self> {
        check(
            rsa.n().num_bits() == 15360
                && rsa.e().to_vec() == [1, 0, 1]
                && provider(rsa.check_key())?,
        )?;
        let mut rng = rand::rng();
        let slh = slh_dsa::SigningKey::<Sha2_256s>::new(&mut rng);
        let (sqi_public, sqi) = sqisign_rs::generate::<Level5>(&mut OsRng);
        let mayo = provider(KeyPair::<Mayo5>::generate(&mut rng))?;
        let mqom = mqom::keygen(&MQ, &mut rng);
        let mut keys = rsa.n().to_vec();
        keys.extend_from_slice(&slh.verifying_key().to_bytes());
        keys.extend_from_slice(&sqi_public.to_bytes());
        keys.extend_from_slice(mayo.verifying_key().as_ref());
        keys.extend_from_slice(&mqom.public.to_bytes());
        check(keys.len() == KEY_BYTES)?;
        Ok(Self {
            rsa: provider(PKey::from_rsa(rsa))?,
            slh,
            sqi,
            mayo,
            mqom,
            keys,
        })
    }
    pub fn fingerprint(&self) -> [u8; 64] {
        hash(&[b"issuer", &self.keys])
    }
    pub(super) fn certify(&self, subject: &[u8]) -> Result<Vec<u8>> {
        let m = hash(&[b"prekey", subject, &self.keys]);
        let mut signer = provider(PssSigner::new(MessageDigest::sha512(), &self.rsa))?;
        provider(signer.set_rsa_padding(Padding::PKCS1_PSS))?;
        provider(signer.set_rsa_mgf1_md(MessageDigest::sha512()))?;
        provider(signer.set_rsa_pss_saltlen(RsaPssSaltlen::DIGEST_LENGTH))?;
        let mut out = self.keys.clone();
        out.extend_from_slice(&provider(signer.sign_oneshot_to_vec(&m))?);
        let mut rng = rand::rng();
        let slh: slh_dsa::Signature<Sha2_256s> =
            provider(self.slh.try_sign_with_rng(&mut rng, &m))?;
        out.extend_from_slice(&slh.to_bytes());
        out.extend_from_slice(&provider(self.sqi.sign(&m, &mut OsRng))?.to_bytes());
        let mayo: pq_mayo::Signature<Mayo5> = provider(self.mayo.signing_key().try_sign(&m))?;
        out.extend_from_slice(mayo.as_ref());
        out.extend_from_slice(&provider(self.mqom.secret.sign(&m, &mut rng))?.to_bytes());
        check(out.len() == KEY_BYTES + SIG_BYTES)?;
        Ok(out)
    }
}

pub(super) fn verify(subject: &[u8], cert: &[u8], pin: Option<&[u8; 64]>) -> Result<[u8; 64]> {
    let mut all = Fields(cert);
    let public = all.bytes(KEY_BYTES)?;
    let mut keys = Fields(public);
    let mut signatures = Fields(all.bytes(SIG_BYTES)?);
    all.finish()?;
    let fingerprint = hash(&[b"issuer", public]);
    check(pin.is_none_or(|expected| expected == &fingerprint))?;
    let m = hash(&[b"prekey", subject, public]);

    let n = decode(BigNum::from_slice(keys.bytes(RSA)?))?;
    check(n.num_bits() == 15360 && n.is_odd())?;
    let rsa = decode(Rsa::from_public_components(
        n,
        provider(BigNum::from_u32(65537))?,
    ))?;
    let rsa = decode(PKey::from_rsa(rsa))?;
    let mut verifier = provider(PssVerifier::new(MessageDigest::sha512(), &rsa))?;
    provider(verifier.set_rsa_padding(Padding::PKCS1_PSS))?;
    provider(verifier.set_rsa_mgf1_md(MessageDigest::sha512()))?;
    provider(verifier.set_rsa_pss_saltlen(RsaPssSaltlen::DIGEST_LENGTH))?;
    check(decode(verifier.verify_oneshot(signatures.bytes(RSA)?, &m))?)?;

    let slh = decode(slh_dsa::VerifyingKey::<Sha2_256s>::try_from(
        keys.bytes(64)?,
    ))?;
    let sig = decode(slh_dsa::Signature::try_from(signatures.bytes(29792)?))?;
    check(slh.verify(&m, &sig).is_ok())?;

    let sqi = decode(sqisign_rs::PublicKey::<Level5>::from_bytes(
        keys.bytes(169)?,
    ))?;
    let sig = decode(sqisign_rs::Signature::from_bytes(signatures.bytes(406)?))?;
    check(sqi.verify(&m, &sig).is_ok())?;

    let mayo = decode(pq_mayo::VerifyingKey::<Mayo5>::try_from(keys.bytes(5554)?))?;
    let sig = decode(pq_mayo::Signature::<Mayo5>::try_from(
        signatures.bytes(964)?,
    ))?;
    check(mayo.verify(&m, &sig).is_ok())?;

    let mqom = decode(mqom::PublicKey::from_bytes(&MQ, keys.bytes(104)?))?;
    let sig = decode(mqom::Signature::from_bytes(&MQ, signatures.bytes(10804)?))?;
    check(mqom.verify(&m, &sig))?;
    signatures.finish()?;
    keys.finish()?;
    Ok(fingerprint)
}
