//! Backup metadata checks. Event bodies are verified separately. The local
//! owner determines the conversation of each restored deletion marker.
use crate::{
    Result,
    protocol::{community_owner, id, integer, js_json, public_key, s, valid_group_address},
    validation,
};
use serde_json::Value as V;
use std::collections::HashSet;
const PREFS: &str = "The saved chat preferences are invalid.";
const CHATS: &str = "The saved deleted chats are invalid.";
const MESSAGES: &str = "The saved deleted messages are invalid.";
const LIMIT: usize = 250_000;

fn room(cid: &str) -> bool {
    valid_group_address(cid) || community_owner(cid).is_some()
}
fn conversation(cid: &str) -> bool {
    public_key(cid) || room(cid)
}
fn key(value: &str) -> bool {
    conversation(value)
        || value
            .split_once(":channel:")
            .is_some_and(|(cid, channel)| community_owner(cid).is_some() && id(channel))
}
fn strings(value: &V, check: impl Fn(&str) -> bool) -> bool {
    value
        .as_array()
        .is_some_and(|a| a.iter().all(|v| v.as_str().is_some_and(&check)))
}
fn limited(value: &V, check: impl Fn(&str) -> bool) -> bool {
    value.as_array().is_some_and(|a| a.len() <= LIMIT) && strings(value, check)
}
fn time(value: &V, lower: i64) -> bool {
    integer(value).is_some_and(|v| v >= lower)
}
fn event_key(value: &str, cid: &str, owner: &str) -> bool {
    let Some((author, rest)) = value.split_once(':') else {
        return false;
    };
    let Some((target, event)) = rest.rsplit_once(':') else {
        return false;
    };
    public_key(author)
        && id(event)
        && conversation(target)
        && (if room(target) || author == owner {
            target
        } else {
            author
        }) == cid
}
fn message_key(value: &str, cid: &str, owner: &str, legacy: bool) -> bool {
    let Ok(tuple) = serde_json::from_str::<V>(value) else {
        return false;
    };
    let Some(parts) = tuple.as_array() else {
        return false;
    };
    if js_json(&tuple) != value {
        return false;
    }
    if community_owner(cid).is_some() {
        return !legacy
            && parts.len() == 3
            && parts[0].as_str().is_some_and(public_key)
            && parts[1].as_str().is_some_and(id)
            && parts[2].as_str().is_some_and(id);
    }
    if parts.len() != 2 || !parts[0].as_str().is_some_and(public_key) {
        return false;
    }
    if valid_group_address(cid) {
        if legacy {
            return false;
        }
    } else if parts[0] != owner && parts[0] != cid {
        return false;
    }
    parts[1].as_str().is_some_and(|v| {
        if legacy {
            (1..=160).contains(&v.encode_utf16().count())
        } else {
            id(v)
        }
    })
}
fn deletion(row: &V, cid: &str, owner: &str, now: i64) -> bool {
    conversation(cid)
        && time(&row["deletedAt"], 0)
        && limited(&row["eventKeys"], |v| event_key(v, cid, owner))
        && row.get("attachmentIds").is_none_or(|a| limited(a, id))
        && row
            .get("group")
            .is_none_or(|g| s(g, "id") == cid && validation::group(g, now))
        && row.get("leftMembers").is_none_or(|a| {
            row["group"]["members"]
                .as_array()
                .is_some_and(|members| strings(a, |v| members.iter().any(|m| m == v)))
        })
}
fn removed(row: &V, cid: &str, owner: &str, now: i64) -> bool {
    if !limited(&row["messageIds"], id)
        || row
            .get("legacyKeys")
            .is_some_and(|a| !limited(a, |v| message_key(v, cid, owner, true)))
        || row
            .get("attachmentKeys")
            .is_some_and(|a| !limited(a, |v| message_key(v, cid, owner, false)))
    {
        return false;
    }
    let Some(items) = row.get("groupEvents") else {
        return true;
    };
    let Some(items) = items.as_array().filter(|a| a.len() <= LIMIT) else {
        return false;
    };
    // Event keys were checked against this conversation by deletion().
    let Some(allowed) = row["eventKeys"].as_array() else {
        return false;
    };
    let allowed: HashSet<_> = allowed.iter().filter_map(V::as_str).collect();
    let mut seen = HashSet::new();
    items.iter().all(|v| {
        let key = s(v, "key");
        allowed.contains(key)
            && seen.insert(key)
            && s(&v["group"], "id") == cid
            && validation::group(&v["group"], now)
            && time(&v["receivedAt"], 0)
            && time(&v["timestamp"], 1)
            && v.get("sequence").is_none_or(|t| time(t, 1))
    })
}
pub fn validate(p: &V, owner: &str, now: i64) -> Result<()> {
    if !public_key(owner) {
        return Err(PREFS);
    }
    if p.get("closedRetention").is_some_and(|v| !strings(v, room)) {
        return Err("The saved terminal conversation state is invalid.");
    }
    if p.get("relationshipBoundaries").is_some_and(|v| {
        !v.as_object()
            .is_some_and(|map| map.iter().all(|(k, t)| public_key(k) && time(t, 1)))
    }) {
        return Err("The saved relationship boundaries are invalid.");
    }
    if !strings(&p["accepted"], conversation)
        || !strings(&p["blocked"], public_key)
        || !p["readReceipts"].is_boolean()
        || !p["notifications"].as_object().is_some_and(|map| {
            map.iter()
                .all(|(k, v)| key(k) && matches!(v.as_str(), Some("all" | "mentions" | "muted")))
        })
        || !p["readAt"]
            .as_object()
            .is_some_and(|map| map.iter().all(|(k, v)| key(k) && time(v, 0)))
    {
        return Err(PREFS);
    }
    if p.get("terminatedGroups")
        .is_some_and(|v| !strings(v, valid_group_address))
    {
        return Err("The saved terminal group states are invalid.");
    }
    if p.get("archived").is_some_and(|v| !strings(v, conversation)) {
        return Err("The saved archived chats are invalid.");
    }
    if p.get("directOnly")
        .is_some_and(|v| !strings(v, |peer| public_key(peer) && peer != owner))
    {
        return Err("The saved direct-only policy is invalid.");
    }
    if let Some(codes) = p.get("pairByCode") {
        let direct: HashSet<_> = p["directOnly"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(V::as_str)
            .collect();
        if !strings(codes, |peer| direct.contains(peer)) {
            return Err("The saved pairing policy is invalid.");
        }
    }
    for (field, error) in [("deleted", CHATS), ("deletedMessages", MESSAGES)] {
        let Some(rows) = p.get(field) else { continue };
        for (cid, row) in rows.as_object().ok_or(error)? {
            if !deletion(row, cid, owner, now) {
                return Err(CHATS);
            }
            if field == "deletedMessages" && !removed(row, cid, owner, now) {
                return Err(MESSAGES);
            }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn backup_cannot_downgrade_pairing_or_move_deletions() {
        let owner = format!("04{}", "a".repeat(128));
        let peer = format!("04{}", "b".repeat(128));
        let uid = "12345678-1234-4000-8000-123456789abc";
        let mut p = json!({"accepted":[peer],"blocked":[],"readAt":{},"readReceipts":true,"notifications":{},
        "directOnly":[peer],"pairByCode":[peer],"deletedMessages":{(peer.as_str()):{
        "deletedAt":1,"eventKeys":[format!("{peer}:{owner}:{uid}")],"messageIds":[uid],"attachmentKeys":[json!([owner,uid]).to_string()]}}});
        assert!(validate(&p, &owner, 100).is_ok());
        p["directOnly"] = json!([]);
        assert!(validate(&p, &owner, 100).is_err());
        p["directOnly"] = json!([peer]);
        p["deletedMessages"][&peer]["eventKeys"] = json!([format!("{owner}:{owner}:{uid}")]);
        assert_eq!(validate(&p, &owner, 100), Err(CHATS));
        p["deletedMessages"][&peer]["eventKeys"] = json!([]);
        p["deletedMessages"][&peer]["attachmentKeys"] =
            json!([format!("[ \"{owner}\",\"{uid}\"]")]);
        assert_eq!(validate(&p, &owner, 100), Err(MESSAGES));
    }
}
