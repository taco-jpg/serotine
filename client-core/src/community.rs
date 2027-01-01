//! Signed invitation links. QR encodings omit redundant chain fields.
//! Reconstruct the full transfer sequence before validating any invitation.
use crate::protocol::{self, community_owner, exact, id, js_json, n, s, text};
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD as URL};
use serde_json::{Value as V, json};

pub fn invite_text(v: &V) -> String {
    let mut fields = vec![json!(if v["version"] == 2 {
        "serotine:community-invite:v2"
    } else {
        "serotine:community-invite:v1"
    })];
    fields.extend(
        [
            "version",
            "communityId",
            "owner",
            "name",
            "description",
            "admission",
            "history",
            "inviteGeneration",
            "token",
            "expiresAt",
        ]
        .iter()
        .map(|key| v[key].clone()),
    );
    if v["version"] == 2 {
        fields.push(v["transfers"].clone())
    }
    js_json(&V::Array(fields))
}
pub fn valid(v: &V, now: i64) -> bool {
    let address = s(v, "communityId");
    let Some(founder) = community_owner(address) else {
        return false;
    };
    let modern = v["version"] == 2;
    if !exact(
        v,
        &[
            "version",
            "communityId",
            "owner",
            "name",
            "description",
            "admission",
            "history",
            "inviteGeneration",
            "token",
            "expiresAt",
            "signature",
        ],
        if modern { &["transfers"] } else { &[] },
    ) || (!modern && v["version"] != 1)
        || !text(&v["name"], 80, false)
        || !text(&v["description"], 500, true)
        || !matches!(s(v, "admission"), "direct" | "approval")
        || v["history"] != "after-join"
        || n(v, "inviteGeneration") < 1
        || !id(s(v, "token"))
        || n(v, "expiresAt") <= now.max(0)
        || !protocol::lower_hex(s(v, "signature"), 128)
    {
        return false;
    }
    if modern && !protocol::valid_community_transfers(address, &v["transfers"]) {
        return false;
    }
    let owner = v["transfers"]
        .as_array()
        .and_then(|a| a.last())
        .map(|t| s(t, "to"))
        .unwrap_or(founder);
    s(v, "owner") == owner && protocol::verify_signature(&invite_text(v), s(v, "signature"), owner)
}
fn compact(v: &V) -> Option<String> {
    Some(URL.encode(hex::decode(v.as_str()?).ok()?))
}
fn expand(v: &V, bytes: usize) -> Option<String> {
    let data = URL.decode(v.as_str()?).ok()?;
    (data.len() == bytes).then(|| hex::encode(data))
}
pub fn token(v: &V) -> Option<String> {
    if v["version"] != 2 {
        return Some(URL.encode(js_json(v)));
    }
    let id = s(v, "communityId");
    let owner = community_owner(id)?;
    let mut chain = Vec::new();
    for t in v["transfers"].as_array()? {
        chain.push(json!([
            compact(&t["to"])?,
            t["epoch"],
            compact(&t["stateHash"])?,
            compact(&t["signature"])?
        ]));
    }
    let wire = json!([
        2,
        compact(&json!(owner))?,
        id.rsplit(':').next()?,
        v["name"],
        v["description"],
        i32::from(v["admission"] != "direct"),
        v["inviteGeneration"],
        v["token"],
        v["expiresAt"],
        compact(&v["signature"])?,
        chain
    ]);
    Some(URL.encode(js_json(&wire)))
}
fn unpack(v: V) -> Option<V> {
    if !v.is_array() {
        return Some(v);
    }
    if v.as_array()?.len() != 11
        || v[0] != 2
        || (v[5] != 0 && v[5] != 1)
        || v[10].as_array()?.len() > 32
    {
        return None;
    }
    let mut owner = expand(&v[1], 65)?;
    let address = format!("community:{owner}:{}", v[2].as_str()?);
    let mut previous = String::new();
    let mut chain = Vec::new();
    for item in v[10].as_array()? {
        if item.as_array()?.len() != 4 {
            return None;
        }
        let to = expand(&item[0], 65)?;
        let signature = expand(&item[3], 64)?;
        chain.push(json!({"from":owner,"to":to,"epoch":item[1],"previous":previous,"stateHash":expand(&item[2],32)?,"signature":signature}));
        owner = to;
        previous = signature;
    }
    Some(
        json!({"version":2,"communityId":address,"owner":owner,"name":v[3],"description":v[4],
        "admission":if v[5]==0 {"direct"}else{"approval"},"history":"after-join","inviteGeneration":v[6],
        "token":v[7],"expiresAt":v[8],"signature":expand(&v[9],64)?,"transfers":chain}),
    )
}
pub fn parse_token(token: &str, now: i64) -> Option<String> {
    if token.len() > 48_000 {
        return None;
    }
    let v = unpack(serde_json::from_slice(&URL.decode(token).ok()?).ok()?)?;
    valid(&v, now).then(|| js_json(&v))
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    #[test]
    fn both_link_formats_preserve_signed_fields_and_expire() {
        let key = SigningKey::from_slice(&[5; 32]).unwrap();
        let owner = hex::encode(key.verifying_key().to_encoded_point(false).as_bytes());
        let uid = "00000000-0000-4000-8000-000000000001";
        for version in [1, 2] {
            let mut v = json!({"version":version,"communityId":format!("community:{owner}:{uid}"),"owner":owner,"name":"A","description":"☃","admission":"approval","history":"after-join","inviteGeneration":2,"token":uid,"expiresAt":100});
            if version == 2 {
                v["transfers"] = json!([])
            }
            let sig: Signature = key.sign(invite_text(&v).as_bytes());
            v["signature"] = json!(hex::encode(sig.to_bytes()));
            let packed = token(&v).unwrap();
            let restored: V = serde_json::from_str(&parse_token(&packed, 99).unwrap()).unwrap();
            assert_eq!(restored, v);
            assert_eq!(parse_token(&packed, 100), None);
            v["name"] = json!("B");
            assert_eq!(parse_token(&token(&v).unwrap(), 1), None);
        }
    }
}
