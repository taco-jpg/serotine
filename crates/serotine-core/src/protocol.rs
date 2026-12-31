//! Browser-compatible wire types and validators. The relay never decrypts content.
use base64::{Engine, engine::general_purpose::STANDARD};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;

pub const AUTH_WINDOW_MS: i64 = 60_000;
pub const MAX_SAFE_INTEGER: i64 = 9_007_199_254_740_991;
pub const MAX_PACKET_LENGTH: usize = 1_950_000;
pub const MAX_SIGNAL_PACKET_LENGTH: usize = 64_000;
pub const MAX_EVENT_PACKET_LENGTH: usize = 128_000;
pub const MAX_EVENT_SENDS_PER_MINUTE: i64 = 2_000;
pub const MAX_RETAINED_EVENT_COUNT: i64 = 16_000;
pub const MAX_RETAINED_EVENT_BYTES: i64 = 512 * 1024 * 1024;
pub const MESSAGE_PAGE_SIZE: usize = 4;
pub const EVENT_FEED_PAGE_SIZE: usize = 50;
pub const GROUP_INVITATION_MS: i64 = 7 * 86_400_000;
pub const SUITE: &str =
    "Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RequestProof {
    pub public_key: String,
    pub timestamp: i64,
    pub nonce: String,
    pub signature: String,
}
pub fn lower_hex(s: &str, length: usize) -> bool {
    s.len() == length
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
pub fn public_key(s: &str) -> bool {
    s.starts_with("04") && lower_hex(s, 130)
}
pub fn hash(s: &str) -> bool {
    lower_hex(s, 64)
}
pub fn id(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 36
        && b[8] == b'-'
        && b[13] == b'-'
        && b[18] == b'-'
        && b[23] == b'-'
        && b[14] == b'4'
        && matches!(b[19], b'8' | b'9' | b'a' | b'b')
        && b.iter().enumerate().all(|(i, &v)| {
            [8, 13, 18, 23].contains(&i) || v.is_ascii_digit() || (b'a'..=b'f').contains(&v)
        })
}
pub fn integer(v: &Value) -> Option<i64> {
    if let Some(n) = v.as_i64() {
        return (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER)
            .contains(&n)
            .then_some(n);
    }
    let n = v.as_f64()?;
    (n.is_finite() && n.fract() == 0.0 && n.abs() <= MAX_SAFE_INTEGER as f64).then_some(n as i64)
}
pub fn s<'a>(v: &'a Value, key: &str) -> &'a str {
    v.get(key).and_then(Value::as_str).unwrap_or("")
}
pub fn n(v: &Value, key: &str) -> i64 {
    v.get(key).and_then(integer).unwrap_or(0)
}
pub fn exact(v: &Value, required: &[&str], optional: &[&str]) -> bool {
    v.as_object().is_some_and(|o| {
        required.iter().all(|k| o.contains_key(*k))
            && o.keys()
                .all(|k| required.contains(&k.as_str()) || optional.contains(&k.as_str()))
    })
}
pub fn text(v: &Value, maximum: usize, empty: bool) -> bool {
    v.as_str()
        .is_some_and(|s| s.encode_utf16().count() <= maximum && (empty || !s.trim().is_empty()))
}
pub fn unique_keys(v: &Value, maximum: usize) -> bool {
    v.as_array().is_some_and(|a| {
        a.len() <= maximum
            && a.iter().all(|x| x.as_str().is_some_and(public_key))
            && a.iter()
                .filter_map(Value::as_str)
                .collect::<HashSet<_>>()
                .len()
                == a.len()
    })
}
pub fn valid_group_address(s: &str) -> bool {
    s.strip_prefix("group:").is_some_and(id)
}
pub fn community_owner(address: &str) -> Option<&str> {
    let rest = address.strip_prefix("community:")?;
    let (owner, key) = rest.split_once(':')?;
    (public_key(owner) && id(key)).then_some(owner)
}

/// Matches JSON.stringify for signed JSON. Numeric property names are enumerated
/// first, then remaining properties in insertion order. ryu-js supplies the
/// ECMAScript floating point representation (including exponent thresholds).
pub fn js_json(value: &Value) -> String {
    fn index(key: &str) -> Option<u32> {
        let n = key.parse::<u32>().ok()?;
        (n != u32::MAX && n.to_string() == key).then_some(n)
    }
    fn write(v: &Value, out: &mut String) {
        match v {
            Value::Null => out.push_str("null"),
            Value::Bool(b) => out.push_str(if *b { "true" } else { "false" }),
            Value::Number(n) => {
                let f = n.as_f64().unwrap_or(0.0);
                if f == 0.0 {
                    out.push('0');
                } else {
                    out.push_str(ryu_js::Buffer::new().format(f));
                }
            }
            Value::String(s) => {
                out.push_str(&serde_json::to_string(s).expect("string serialization"))
            }
            Value::Array(a) => {
                out.push('[');
                for (i, item) in a.iter().enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    write(item, out);
                }
                out.push(']');
            }
            Value::Object(o) => {
                out.push('{');
                let mut indices: Vec<_> = o
                    .iter()
                    .filter_map(|(k, v)| index(k).map(|i| (i, k, v)))
                    .collect();
                indices.sort_by_key(|(i, _, _)| *i);
                let ordered = indices
                    .into_iter()
                    .map(|(_, k, v)| (k, v))
                    .chain(o.iter().filter(|(k, _)| index(k).is_none()));
                for (i, (key, value)) in ordered.enumerate() {
                    if i > 0 {
                        out.push(',');
                    }
                    out.push_str(&serde_json::to_string(key).expect("key serialization"));
                    out.push(':');
                    write(value, out);
                }
                out.push('}');
            }
        }
    }
    let mut result = String::new();
    write(value, &mut result);
    result
}
pub use exact as exact_keys;
pub use id as valid_id;
pub use js_json as js_stringify;
pub use public_key as valid_peer;

pub fn request_text(action: &str, data: &Value, proof: &RequestProof) -> String {
    js_json(&json!([
        "serotine:request:v2",
        action,
        proof.public_key,
        proof.timestamp,
        proof.nonce,
        data
    ]))
}
pub fn verify_ecdsa(public_key: &str, signature: &[u8], text: &str) -> bool {
    let Ok(raw) = hex::decode(public_key) else {
        return false;
    };
    let Ok(key) = VerifyingKey::from_sec1_bytes(&raw) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    key.verify(text.as_bytes(), &signature).is_ok()
}
pub fn verify_signature(text: &str, signature_hex: &str, key: &str) -> bool {
    if !lower_hex(signature_hex, 128) || !public_key(key) {
        return false;
    }
    hex::decode(signature_hex).is_ok_and(|signature| verify_ecdsa(key, &signature, text))
}
pub fn decode_base64(value: &str, length: usize) -> Option<Vec<u8>> {
    if value.len() != 4 * length.div_ceil(3) {
        return None;
    }
    let bytes = STANDARD.decode(value).ok()?;
    (bytes.len() == length && STANDARD.encode(&bytes) == value).then_some(bytes)
}
pub fn verify_bundle(bundle: &Value, address: &str) -> bool {
    if !exact(bundle, &["address", "kem", "verification", "binding"], &[])
        || !public_key(address)
        || s(bundle, "address") != address
        || decode_base64(s(bundle, "kem"), 1665).is_none()
        || decode_base64(s(bundle, "verification"), 2592).is_none()
    {
        return false;
    }
    let Some(signature) = decode_base64(s(bundle, "binding"), 64) else {
        return false;
    };
    let text = js_json(&json!([
        SUITE,
        "address binding",
        address,
        bundle["kem"],
        bundle["verification"]
    ]));
    verify_ecdsa(address, &signature, &text)
}
pub fn valid_retention_scopes(value: &Value) -> bool {
    value.as_array().is_some_and(|v| {
        v.len() <= 100
            && v.iter().all(|s| s.as_str().is_some_and(hash))
            && v.iter()
                .filter_map(Value::as_str)
                .collect::<HashSet<_>>()
                .len()
                == v.len()
    })
}
pub fn valid_community_transfers(address: &str, transfers: &Value) -> bool {
    let Some(mut owner) = community_owner(address) else {
        return false;
    };
    let Some(transfers) = transfers.as_array() else {
        return false;
    };
    if transfers.len() > 32 {
        return false;
    }
    let mut previous = "";
    let mut epoch = 0;
    for t in transfers {
        if !exact(
            t,
            &["from", "to", "epoch", "previous", "stateHash", "signature"],
            &[],
        ) || s(t, "from") != owner
            || !public_key(s(t, "to"))
            || s(t, "to") == owner
            || integer(&t["epoch"]).is_none()
            || n(t, "epoch") <= epoch
            || s(t, "previous") != previous
            || !hash(s(t, "stateHash"))
            || !lower_hex(s(t, "signature"), 128)
        {
            return false;
        }
        let text = js_json(&json!([
            "serotine:community-transfer:v2",
            address,
            t["from"],
            t["to"],
            t["epoch"],
            t["previous"],
            t["stateHash"]
        ]));
        if !verify_signature(&text, s(t, "signature"), owner) {
            return false;
        }
        owner = s(t, "to");
        previous = s(t, "signature");
        epoch = n(t, "epoch");
    }
    true
}
pub fn valid_retention_descriptor(v: &Value, now: i64) -> bool {
    let Some(time) = v.get("timestamp").and_then(integer) else {
        return false;
    };
    if time <= 0 || time > now + AUTH_WINDOW_MS {
        return false;
    }
    match s(v, "kind") {
        "direct" => {
            exact(v, &["kind", "first", "second", "timestamp"], &[])
                && public_key(s(v, "first"))
                && public_key(s(v, "second"))
                && s(v, "first") <= s(v, "second")
        }
        "group" => {
            exact(v, &["kind", "founder", "key", "timestamp"], &[])
                && public_key(s(v, "founder"))
                && id(s(v, "key"))
        }
        "community" => {
            exact(v, &["kind", "founder", "key", "timestamp"], &["transfers"])
                && public_key(s(v, "founder"))
                && id(s(v, "key"))
                && valid_community_transfers(
                    &format!("community:{}:{}", s(v, "founder"), s(v, "key")),
                    v.get("transfers").unwrap_or(&json!([])),
                )
        }
        _ => false,
    }
}
pub fn retention_scope_id(v: &Value) -> String {
    let value = if s(v, "kind") == "direct" {
        json!(["serotine-retention-v1", "direct", v["first"], v["second"]])
    } else {
        json!(["serotine-retention-v1", v["kind"], v["founder"], v["key"]])
    };
    hex::encode(Sha256::digest(js_json(&value).as_bytes()))
}
pub fn direct_retention(first: &str, second: &str, timestamp: i64) -> Value {
    let (first, second) = if first <= second {
        (first, second)
    } else {
        (second, first)
    };
    json!({"kind":"direct","first":first,"second":second,"timestamp":timestamp})
}
pub fn group_invitation_text(i: &Value) -> String {
    js_json(&json!([
        "serotine:group-invitation:v1",
        i["id"],
        i["groupId"],
        i["admin"],
        i["invitee"],
        i["createdAt"],
        i["expiresAt"]
    ]))
}
pub fn valid_group_invitation(i: &Value, now: i64) -> bool {
    exact(
        i,
        &[
            "id",
            "groupId",
            "admin",
            "invitee",
            "createdAt",
            "expiresAt",
            "signature",
        ],
        &[],
    ) && id(s(i, "id"))
        && valid_group_address(s(i, "groupId"))
        && public_key(s(i, "admin"))
        && public_key(s(i, "invitee"))
        && s(i, "admin") != s(i, "invitee")
        && integer(&i["createdAt"]).is_some()
        && n(i, "createdAt") > 0
        && n(i, "createdAt") <= now + AUTH_WINDOW_MS
        && integer(&i["expiresAt"]).is_some()
        && n(i, "expiresAt") > n(i, "createdAt")
        && n(i, "expiresAt") - n(i, "createdAt") <= GROUP_INVITATION_MS
        && verify_signature(&group_invitation_text(i), s(i, "signature"), s(i, "admin"))
}
pub fn valid_group_acceptance(a: &Value, now: i64) -> bool {
    let i = &a["invitation"];
    exact(a, &["invitation", "acceptedAt", "signature"], &[])
        && valid_group_invitation(i, now)
        && integer(&a["acceptedAt"]).is_some()
        && n(a, "acceptedAt") >= n(i, "createdAt") - AUTH_WINDOW_MS
        && n(a, "acceptedAt") < n(i, "expiresAt")
        && n(a, "acceptedAt") <= now + AUTH_WINDOW_MS
        && verify_signature(
            &js_json(&json!([
                "serotine:group-acceptance:v1",
                group_invitation_text(i),
                i["signature"],
                a["acceptedAt"]
            ])),
            s(a, "signature"),
            s(i, "invitee"),
        )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn javascript_property_and_number_serialization() {
        let input: Value =
            serde_json::from_str(r#"{"b":1.0,"10":1e20,"2":-0.0,"a":0.000001,"01":1e-7}"#).unwrap();
        assert_eq!(
            js_json(&input),
            r#"{"2":0,"10":100000000000000000000,"b":1,"a":0.000001,"01":1e-7}"#
        );
    }
    #[test]
    fn strict_wire_identifiers() {
        assert!(id("7eadb399-d7bc-4877-9cd9-c684e8463d8b"));
        assert!(!id("7EADB399-d7bc-4877-9cd9-c684e8463d8b"));
        assert!(!id("7eadb399-d7bc-1877-9cd9-c684e8463d8b"));
        assert!(!id("7eadb399-d7bc-4877-7cd9-c684e8463d8b"));
        assert!(!valid_retention_scopes(&json!([
            "a".repeat(64),
            "a".repeat(64)
        ])));
    }
}
