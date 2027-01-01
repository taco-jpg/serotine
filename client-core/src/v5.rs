//! Serotine v5 staging. Local records only. The host encrypts and commits the
//! returned snapshot and delivery record together, or discards both on error.
//! Signal wire version 4 is internal to the PQ-only provider, separate from
//! Serotine envelope version 5. No classical-only initiation or policy exists.
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use rusty_ratchet::{
    self as rr, CiphertextMessage, CryptoStore, IdentityKey, IdentityKeyPair, KeyPair,
    KyberPreKeyId, KyberPreKeyRecord, PqPreKeyBundle, PreKeyId, PreKeyRecord, ProtocolAddress,
    ProtocolPolicy::PqRequired, PublicKey, SessionRecord, SignedPreKeyId, SignedPreKeyRecord, kem,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    time::{Duration, UNIX_EPOCH},
};
use zeroize::{Zeroize, Zeroizing};

fn invalid() -> rr::Error {
    rr::Error::store("Invalid v5 device or session")
}
fn decode(s: &str) -> rr::Result<Zeroizing<Vec<u8>>> {
    B64.decode(s).map(Zeroizing::new).map_err(|_| invalid())
}
fn field<'a>(v: &'a Value, key: &str) -> rr::Result<&'a str> {
    v[key].as_str().ok_or_else(invalid)
}
fn fingerprint(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Slot {
    classic: String,
    pq: String,
    issued: u64,
}
impl Drop for Slot {
    fn drop(&mut self) {
        self.classic.zeroize();
        self.pq.zeroize()
    }
}
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Device {
    identity: String,
    signed: String,
    serial: u32,
    slots: BTreeMap<u32, Slot>,
    sessions: BTreeMap<String, String>,
}
impl Drop for Device {
    fn drop(&mut self) {
        self.identity.zeroize();
        self.signed.zeroize();
        for s in self.sessions.values_mut() {
            s.zeroize()
        }
    }
}
impl Device {
    fn new(now: u64) -> Self {
        let mut rng = rand::rng();
        let identity = IdentityKeyPair::generate(&mut rng);
        let signed = SignedPreKeyRecord::generate(1.into(), now, &identity, &mut rng);
        Self {
            identity: B64.encode(identity.serialize()),
            signed: B64.encode(signed.serialize()),
            serial: 0,
            slots: BTreeMap::new(),
            sessions: BTreeMap::new(),
        }
    }
    fn issue(&mut self, now: u64) -> rr::Result<Value> {
        // Keep unconsumed secrets for the offer TTL plus the relay retention window.
        self.slots
            .retain(|_, s| s.issued.saturating_add(15 * 86_400_000) > now);
        if self.slots.len() >= 128 {
            return Err(invalid());
        }
        self.serial = self.serial.checked_add(1).ok_or_else(invalid)?;
        let id = self.serial;
        let mut rng = rand::rng();
        let pair = self.get_identity_key_pair()?;
        let spk = self.get_signed_pre_key(1.into())?;
        let one = PreKeyRecord {
            id: id.into(),
            key_pair: KeyPair::generate(&mut rng),
        };
        let pq =
            KyberPreKeyRecord::generate(kem::KeyType::MlKem1024, id.into(), now, &pair, &mut rng);
        let mut bytes = Vec::with_capacity(1763);
        bytes.extend(one.key_pair.public_key.serialize());
        bytes.extend(spk.key_pair.public_key.serialize());
        bytes.extend(&spk.signature);
        bytes.extend(pq.key_pair.public_key.serialize().iter());
        bytes.extend(&pq.signature);
        self.slots.insert(
            id,
            Slot {
                classic: B64.encode(one.serialize()),
                pq: B64.encode(pq.serialize()),
                issued: now,
            },
        );
        Ok(json!({"id":id,"bundle":B64.encode(bytes)}))
    }
}
impl CryptoStore for Device {
    fn get_identity_key_pair(&self) -> rr::Result<IdentityKeyPair> {
        IdentityKeyPair::try_from(decode(&self.identity)?.as_slice())
    }
    fn get_local_registration_id(&self) -> rr::Result<u32> {
        Ok(1)
    }
    fn save_identity(&mut self, a: &ProtocolAddress, i: &IdentityKey) -> rr::Result<bool> {
        self.ensure_trusted(a, i)?;
        Ok(false)
    }
    fn is_trusted_identity(&self, a: &ProtocolAddress, i: &IdentityKey) -> rr::Result<bool> {
        Ok(fingerprint(&i.serialize()) == a.name())
    }
    fn load_session(&self, a: &ProtocolAddress) -> rr::Result<Option<SessionRecord>> {
        self.sessions
            .get(a.name())
            .map(|s| SessionRecord::deserialize(&decode(s)?).map_err(|_| invalid()))
            .transpose()
    }
    fn store_session(&mut self, a: &ProtocolAddress, r: &SessionRecord) -> rr::Result<()> {
        if !r
            .session_state()
            .is_some_and(|s| s.uses_spqr_derivation() && !s.pq_ratchet_state().is_empty())
        {
            return Err(invalid());
        }
        if let Some(mut old) = self
            .sessions
            .insert(a.name().to_owned(), B64.encode(r.serialize()))
        {
            old.zeroize()
        }
        Ok(())
    }
    fn get_pre_key(&self, id: PreKeyId) -> rr::Result<PreKeyRecord> {
        PreKeyRecord::deserialize(&decode(
            &self.slots.get(&u32::from(id)).ok_or_else(invalid)?.classic,
        )?)
    }
    fn save_pre_key(&mut self, _: &PreKeyRecord) -> rr::Result<()> {
        Err(invalid())
    }
    fn remove_pre_key(&mut self, id: PreKeyId) -> rr::Result<()> {
        if !self
            .slots
            .get(&u32::from(id))
            .is_some_and(|s| s.pq.is_empty())
        {
            return Err(invalid());
        }
        self.slots.remove(&u32::from(id));
        Ok(())
    }
    fn get_signed_pre_key(&self, id: SignedPreKeyId) -> rr::Result<SignedPreKeyRecord> {
        if u32::from(id) != 1 {
            return Err(invalid());
        }
        SignedPreKeyRecord::deserialize(&decode(&self.signed)?)
    }
    fn save_signed_pre_key(&mut self, _: &SignedPreKeyRecord) -> rr::Result<()> {
        Err(invalid())
    }
    fn get_kyber_pre_key(&self, id: KyberPreKeyId) -> rr::Result<KyberPreKeyRecord> {
        KyberPreKeyRecord::deserialize(&decode(
            &self.slots.get(&u32::from(id)).ok_or_else(invalid)?.pq,
        )?)
    }
    fn mark_kyber_pre_key_used(
        &mut self,
        id: KyberPreKeyId,
        spk: SignedPreKeyId,
        _: &PublicKey,
    ) -> rr::Result<()> {
        if u32::from(spk) != 1 {
            return Err(invalid());
        }
        self.slots
            .get_mut(&u32::from(id))
            .ok_or_else(invalid)?
            .pq
            .zeroize();
        Ok(())
    }
}
fn parse_bundle(v: &Value, peer: &str) -> rr::Result<PqPreKeyBundle> {
    let id = u32::try_from(v["id"].as_u64().ok_or_else(invalid)?).map_err(|_| invalid())?;
    let i = IdentityKey::decode(&decode(field(v, "identity")?)?)?;
    let b = decode(field(v, "bundle")?)?;
    if id == 0 || fingerprint(&i.serialize()) != peer || b.len() != 1763 {
        return Err(invalid());
    }
    let pq = kem::PublicKey::deserialize(&b[130..1699])?;
    if pq.key_type() != kem::KeyType::MlKem1024 {
        return Err(invalid());
    }
    Ok(PqPreKeyBundle {
        registration_id: 1,
        pre_key: Some((id.into(), PublicKey::deserialize(&b[..33])?)),
        signed_pre_key_id: 1.into(),
        signed_pre_key_public: PublicKey::deserialize(&b[33..66])?,
        signed_pre_key_signature: b[66..130].to_vec(),
        kyber_pre_key_id: id.into(),
        kyber_pre_key_public: pq,
        kyber_pre_key_signature: b[1699..].to_vec(),
        identity_key: i,
    })
}
/// An operation on a disposable trial state. No I/O or shared mutable cache.
pub fn transition(input: &str) -> rr::Result<String> {
    let v: Value = serde_json::from_str(input).map_err(|_| invalid())?;
    let now = v["now"]
        .as_u64()
        .filter(|n| *n < 9_007_199_254_740_991)
        .ok_or_else(invalid)?;
    let clock = UNIX_EPOCH + Duration::from_millis(now);
    let op = field(&v, "op")?;
    let mut local = if op == "create" {
        Device::new(now)
    } else {
        serde_json::from_str::<Device>(field(&v, "state")?).map_err(|_| invalid())?
    };
    let identity = local.get_identity_key_pair()?.identity_key().serialize();
    let device = fingerprint(&identity);
    let mut rng = rand::rng();
    let result = match op {
        "create" => json!({"device":device,"identity":B64.encode(identity)}),
        "issue" => local.issue(now)?,
        "seal" | "open" => {
            let peer = field(&v, "peer")?;
            if !serotine_core::protocol::hash(peer) || peer == device {
                return Err(invalid());
            }
            let addr = ProtocolAddress::new(peer.to_string(), 1.into());
            let bytes = decode(field(&v, "data")?)?;
            if op == "seal" {
                if bytes.len() != 64 {
                    return Err(invalid());
                }
                if !local.sessions.contains_key(peer) {
                    rr::process_pq_prekey_bundle_at(
                        &addr,
                        &mut local,
                        &parse_bundle(&v["offer"], peer)?,
                        clock,
                        &mut rng,
                    )?;
                }
                let msg = rr::message_encrypt_at(
                    &bytes, &addr, None, &mut local, PqRequired, clock, &mut rng,
                )?;
                json!({"initial":msg.is_prekey(),"data":B64.encode(msg.serialized())})
            } else {
                if bytes.len() > 8192 {
                    return Err(invalid());
                }
                let msg =
                    CiphertextMessage::parse(v["initial"].as_bool().ok_or_else(invalid)?, &bytes)?;
                let mut got =
                    rr::message_decrypt_with_policy(&msg, &addr, &mut local, PqRequired, &mut rng)?;
                let plain = Zeroizing::new(std::mem::take(&mut got.plaintext));
                if plain.len() != 64
                    || got.pre_key_id.map(u32::from) != got.kyber_pre_key_id.map(u32::from)
                {
                    return Err(invalid());
                }
                json!({"data":B64.encode(&*plain)})
            }
        }
        _ => return Err(invalid()),
    };
    let state = serde_json::to_string(&local).map_err(|_| invalid())?;
    Ok(
        json!({"state":state,"result":result,"sessions":local.sessions.keys().collect::<Vec<_>>()})
            .to_string(),
    )
}
#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=v5Transition)]
pub fn browser(input: &str) -> Result<String, wasm_bindgen::JsValue> {
    transition(input)
        .map_err(|_| wasm_bindgen::JsValue::from_str("V5 session authentication failed."))
}
#[cfg(test)]
mod tests {
    use super::*;
    fn run(mut input: Value) -> rr::Result<Value> {
        input["now"] = json!(1_800_000_000_000_u64);
        Ok(serde_json::from_str(&transition(&input.to_string())?).unwrap())
    }
    fn send(src: &mut Value, peer: &Value, offer: &Value, n: u8) -> Value {
        *src=run(json!({"op":"seal","peer":peer,"state":src["state"],"offer":offer,"data":B64.encode([n;64])})).unwrap();
        src["result"].clone()
    }
    fn open(dest: &mut Value, peer: &Value, msg: &Value) -> rr::Result<Vec<u8>> {
        *dest = run(
            json!({"op":"open","peer":peer,"state":dest["state"],"initial":msg["initial"],"data":msg["data"]}),
        )?;
        Ok(B64
            .decode(dest["result"]["data"].as_str().unwrap())
            .unwrap())
    }
    #[test]
    fn pq_roundtrip_ordering_restart_and_single_use() {
        let mut a = run(json!({"op":"create"})).unwrap();
        let mut b = run(json!({"op":"create"})).unwrap();
        let (alice, bob) = (a["result"]["device"].clone(), b["result"]["device"].clone());
        let bi = b["result"]["identity"].clone();
        b = run(json!({"op":"issue","state":b["state"]})).unwrap();
        let mut offer = b["result"].clone();
        offer["identity"] = bi;
        let first = send(&mut a, &bob, &offer, 1);
        let second = send(&mut a, &bob, &Value::Null, 2);
        assert!(open(&mut b, &bob, &first).is_err());
        assert_eq!(open(&mut b, &alice, &second).unwrap(), [2; 64]);
        assert_eq!(open(&mut b, &alice, &first).unwrap(), [1; 64]);
        assert!(open(&mut b, &alice, &first).is_err());
        let consumed: Device = serde_json::from_str(b["state"].as_str().unwrap()).unwrap();
        assert!(consumed.slots.is_empty());
        for n in 3..29 {
            let m = send(&mut b, &alice, &Value::Null, n);
            let mut edited = m.clone();
            let mut bytes = B64.decode(m["data"].as_str().unwrap()).unwrap();
            *bytes.last_mut().unwrap() ^= 1;
            edited["data"] = json!(B64.encode(bytes));
            assert!(open(&mut a, &bob, &edited).is_err());
            assert_eq!(open(&mut a, &bob, &m).unwrap(), [n; 64]);
            let r = send(&mut a, &bob, &Value::Null, n);
            assert_eq!(open(&mut b, &alice, &r).unwrap(), [n; 64]);
        }
    }
}
