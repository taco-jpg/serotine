//! Replay signed directory records without mutating a vault. The host stores
//! a new pin only after the independently witnessed head is also accepted.
use crate::{RequestProof, Result, verify_proof};
use serde_json::{Value, json};
use serotine_core::{
    protocol::{self, n, s},
    v5::DirectoryVerifier,
};
use std::collections::{BTreeMap, HashSet};

const BAD: &str = "Invalid v5 proof.";
const ROLLBACK: &str = "Device directory rolled back.";
const CONFLICT: &str = "Conflicting signed device history.";
const ZERO: &str = "0000000000000000000000000000000000000000000000000000000000000000";

pub fn replay(address: &str, verification: &str, input: &Value) -> Result<Value> {
    if !protocol::public_key(address) {
        return Err(BAD);
    }
    let changes = input["changes"].as_array().ok_or(ROLLBACK)?;
    let pin = &input["pin"];
    let revision = n(pin, "revision");
    if !pin.is_null() && (!(1..=64).contains(&revision) || !protocol::hash(s(pin, "head"))) {
        return Err(BAD);
    }
    if changes.len() > 64 || changes.len() < revision as usize {
        return Err(ROLLBACK);
    }
    let mut head = ZERO.to_owned();
    let mut devices = BTreeMap::new();
    let mut seen = HashSet::new();
    let mut history = Vec::with_capacity(changes.len());
    if !changes.is_empty() {
        let key = DirectoryVerifier::from_binding(verification).ok_or(BAD)?;
        for (i, raw) in changes.iter().enumerate() {
            let raw = raw.as_str().filter(|r| r.len() < 8192).ok_or(BAD)?;
            let d: Value = serde_json::from_str(raw).map_err(|_| BAD)?;
            let index = i as i64 + 1;
            if n(&d, "revision") != index || s(&d, "previous") != head {
                return Err(BAD);
            }
            head = key.change_head(address, &d).ok_or(BAD)?;
            if revision == index && s(pin, "head") != head {
                return Err(CONFLICT);
            }
            let device = s(&d, "device");
            let identity = s(&d, "identity");
            match s(&d, "op") {
                "add" if devices.len() < 4 && seen.insert(device.to_owned()) => {
                    devices.insert(device.to_owned(), identity.to_owned());
                }
                "revoke" if devices.get(device).map(String::as_str) == Some(identity) => {
                    devices.remove(device);
                }
                _ => return Err(BAD),
            }
            history.push(d);
        }
    }
    Ok(json!({"head":head,"revision":history.len(),"changes":history,"devices":devices}))
}

pub fn offered(
    address: &str,
    verification: &str,
    target: &str,
    raw: &str,
    now: i64,
) -> Result<Value> {
    if raw.len() >= 10000
        || !protocol::public_key(address)
        || !protocol::hash(target)
        || !(1..=protocol::MAX_SAFE_INTEGER).contains(&now)
    {
        return Err(BAD);
    }
    let entry = serde_json::from_str(raw).map_err(|_| BAD)?;
    let key = DirectoryVerifier::from_binding(verification).ok_or(BAD)?;
    key.valid_offer(address, target, &entry, now)
        .then_some(entry)
        .ok_or(BAD)
}

pub fn witnessed(input: &Value, now: i64) -> bool {
    let (Some(trusted), Some(receipts)) = (input["trusted"].as_array(), input["proofs"].as_array())
    else {
        return false;
    };
    if !(2..=8).contains(&trusted.len())
        || receipts.len() > 8
        || !(1..=protocol::MAX_SAFE_INTEGER).contains(&now)
    {
        return false;
    }
    let mut verified = HashSet::new();
    for raw in receipts {
        let Some(raw) = raw.as_str().filter(|r| r.len() <= 1024) else {
            continue;
        };
        let Ok(proof) = serde_json::from_str::<RequestProof>(raw) else {
            continue;
        };
        if trusted
            .iter()
            .any(|t| t.as_str() == Some(&proof.public_key))
            && verify_proof("v5:attest", &input["data"], &proof, now).is_ok()
        {
            verified.insert(proof.public_key);
        }
    }
    verified.len() > trusted.len() / 2
}

#[cfg(target_arch = "wasm32")]
mod bindings {
    use super::*;
    use wasm_bindgen::prelude::*;
    #[wasm_bindgen(js_name=directoryV5)]
    pub fn directory(
        address: &str,
        verification: &str,
        input: &str,
    ) -> std::result::Result<String, JsValue> {
        let data = serde_json::from_str(input).map_err(|_| JsValue::from_str(BAD))?;
        replay(address, verification, &data)
            .map(|v| v.to_string())
            .map_err(JsValue::from_str)
    }
    #[wasm_bindgen(js_name=offerV5)]
    pub fn offer(
        address: &str,
        verification: &str,
        target: &str,
        raw: &str,
        now: f64,
    ) -> std::result::Result<String, JsValue> {
        let now = protocol::integer(&json!(now)).ok_or_else(|| JsValue::from_str(BAD))?;
        offered(address, verification, target, raw, now)
            .map(|v| v.to_string())
            .map_err(JsValue::from_str)
    }
    #[wasm_bindgen(js_name=witnessesV5)]
    pub fn witnesses(input: &str, now: f64) -> bool {
        let Some(now) = protocol::integer(&json!(now)) else {
            return false;
        };
        serde_json::from_str(input).is_ok_and(|v| witnessed(&v, now))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn new_account_cannot_reset_a_pin() {
        let address = format!("04{}", "a".repeat(128));
        assert_eq!(
            replay(&address, "", &json!({"changes":[]})).unwrap()["head"],
            ZERO
        );
        assert_eq!(
            replay(
                &address,
                "",
                &json!({"pin":{"revision":1,"head":ZERO},"changes":[]})
            ),
            Err(ROLLBACK)
        );
        assert_eq!(
            replay(
                &address,
                "",
                &json!({"pin":{"revision":-1,"head":ZERO},"changes":[]})
            ),
            Err(BAD)
        );
        assert!(!witnessed(&json!({"trusted":["a","b"],"proofs":[]}), 1000));
    }
}
