//! Wire format for the opt-in v5 per-device packet. Directory entries have
//! already passed witness and identity checks before reaching this module.
use crate::{Result, protocol};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const SUITE: &str = "Serotine-v5/PQXDH-SPQR-1";
const INVALID: &str = "Invalid v5 encrypted message.";

#[derive(Deserialize)]
pub struct Directory {
    pub head: String,
    pub devices: BTreeMap<String, String>,
}
pub type Targets<'a> = BTreeMap<&'a str, (&'a str, &'a str)>;
pub fn destinations<'a>(
    owner: &'a str,
    peer: &'a str,
    source: &str,
    local: &'a Directory,
    remote: &'a Directory,
) -> Result<Targets<'a>> {
    if !local.devices.contains_key(source) || remote.devices.is_empty() {
        return Err("Both accounts must link a v5 device.");
    }
    let mut dest = BTreeMap::new();
    for (address, directory) in [(owner, local), (peer, remote)] {
        if !protocol::public_key(address)
            || !protocol::hash(&directory.head)
            || directory.devices.len() > 4
        {
            return Err(INVALID);
        }
        for (target, identity) in &directory.devices {
            if !protocol::hash(target) {
                return Err(INVALID);
            }
            if address == owner && target == source {
                continue;
            }
            if target == source
                || dest
                    .insert(target.as_str(), (address, identity.as_str()))
                    .is_some()
            {
                return Err(INVALID);
            }
        }
        if owner == peer {
            break;
        }
    }
    Ok(dest)
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Packet {
    version: u8,
    suite: String,
    pub sender: String,
    pub recipient: String,
    pub source: String,
    pub id: String,
    local_head: String,
    peer_head: String,
    pub targets: Vec<String>,
    pub iv: String,
    pub header: String,
    pub body: String,
}
impl Packet {
    pub fn new(
        addresses: (&str, &str),
        source: &str,
        id: &str,
        heads: (&str, &str),
        dest: &Targets<'_>,
        iv: String,
    ) -> Self {
        Self {
            version: 5,
            suite: SUITE.into(),
            sender: addresses.0.into(),
            recipient: addresses.1.into(),
            source: source.into(),
            id: id.into(),
            local_head: heads.0.into(),
            peer_head: heads.1.into(),
            targets: dest.keys().map(|k| k.to_string()).collect(),
            iv,
            header: String::new(),
            body: String::new(),
        }
    }
    pub fn aad(&self) -> String {
        protocol::js_json(&json!([
            self.version,
            self.suite,
            self.sender,
            self.recipient,
            self.source,
            self.id,
            self.local_head,
            self.peer_head,
            self.targets,
            self.iv
        ]))
    }
    pub fn pack(&self, event: bool) -> Result<String> {
        let text = serde_json::to_string(self).map_err(|_| INVALID)?;
        let maximum = if event {
            protocol::MAX_EVENT_PACKET_LENGTH
        } else {
            protocol::MAX_PACKET_LENGTH
        };
        if text.len() > maximum {
            return Err("Encrypted event is too large for this device roster.");
        }
        Ok(text)
    }
    pub fn parse(text: &str, event: Option<&str>) -> Result<Self> {
        if text.len() > protocol::MAX_PACKET_LENGTH {
            return Err(INVALID);
        }
        let obj: Value = serde_json::from_str(text).map_err(|_| INVALID)?;
        if protocol::js_json(&obj) != text {
            return Err(INVALID);
        }
        let p: Self = serde_json::from_value(obj).map_err(|_| INVALID)?;
        if p.version != 5
            || p.suite != SUITE
            || !protocol::id(&p.id)
            || event.is_some_and(|x| x != p.id)
            || !protocol::public_key(&p.sender)
            || !protocol::public_key(&p.recipient)
            || !protocol::hash(&p.local_head)
            || !protocol::hash(&p.peer_head)
            || !protocol::hash(&p.source)
            || protocol::decode_base64(&p.iv, 12).is_none()
            || p.targets.len() > 7
            || p.targets.iter().any(|k| !protocol::hash(k))
            || p.targets.windows(2).any(|w| w[0] >= w[1])
        {
            return Err(INVALID);
        }
        Ok(p)
    }
    pub fn slot(&self, owner: &str, peer: &str, source: &str, direction: &str) -> Result<usize> {
        let parties = match direction {
            "incoming" => (peer, owner),
            "outgoing" => (owner, peer),
            _ => return Err(INVALID),
        };
        if self.sender != parties.0 || self.recipient != parties.1 || self.source == source {
            return Err(INVALID);
        }
        self.targets.iter().position(|t| t == source).ok_or(INVALID)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sorted_fanout_omits_origin_and_rejects_collisions() {
        let a = format!("04{}", "a".repeat(128));
        let b = format!("04{}", "b".repeat(128));
        let (own, linked, peer) = ("0".repeat(64), "f".repeat(64), "c".repeat(64));
        let local = Directory {
            head: own.clone(),
            devices: BTreeMap::from([(own.clone(), "x".into()), (linked.clone(), "y".into())]),
        };
        let remote = Directory {
            head: peer.clone(),
            devices: BTreeMap::from([(peer.clone(), "z".into())]),
        };
        let list = destinations(&a, &b, &own, &local, &remote).unwrap();
        assert_eq!(list.keys().copied().collect::<Vec<_>>(), [&peer, &linked]);
        assert!(destinations(&a, &b, &own, &local, &local).is_err());
        assert_eq!(destinations(&a, &a, &own, &local, &local).unwrap().len(), 1);
        let id = "00000000-0000-4000-8000-000000000001";
        let mut p = Packet::new(
            (&a, &b),
            &own,
            id,
            (&own, &peer),
            &list,
            "AAAAAAAAAAAAAAAA".into(),
        );
        let wire = p.pack(true).unwrap();
        let parsed = Packet::parse(&wire, Some(id)).unwrap();
        assert_eq!(parsed.aad(), p.aad());
        assert_eq!(parsed.slot(&b, &a, &peer, "incoming"), Ok(0));
        assert_eq!(parsed.slot(&a, &b, &linked, "outgoing"), Ok(1));
        assert!(parsed.slot(&a, &b, &own, "outgoing").is_err());
        assert!(parsed.slot(&a, &b, &linked, "incoming").is_err());
        assert!(Packet::parse(&wire, Some("wrong")).is_err());
        p.targets.reverse();
        assert!(Packet::parse(&p.pack(true).unwrap(), None).is_err());
    }
}
