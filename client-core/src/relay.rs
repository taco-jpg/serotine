//! Untrusted relay replies. Bind the feed, cursor and retention metadata to
//! the exact request before the caller can advance the durable cursor.
use crate::protocol::*;
use serde_json::Value;
use std::collections::HashSet;

fn packet(v: &Value, limit: usize) -> bool {
    v.as_str()
        .is_some_and(|p| (32..=limit).contains(&p.encode_utf16().count()))
}
fn message(m: &Value, limit: usize) -> bool {
    id(s(m, "id"))
        && public_key(s(m, "senderPubKey"))
        && public_key(s(m, "recipientPubKey"))
        && packet(&m["encryptedData"], limit)
        && integer(&m["createdAt"]).is_some_and(|v| v >= 0)
}
fn feed(v: &Value, data: &Value, owner: &str) -> bool {
    let Some(rows) = v["messages"].as_array() else {
        return false;
    };
    if rows.len() > EVENT_FEED_PAGE_SIZE
        || !v["hasMore"].is_boolean()
        || (v["hasMore"] == true && rows.len() != EVENT_FEED_PAGE_SIZE)
    {
        return false;
    }
    let requested = |scope: &Value| {
        data["retentionScopes"]
            .as_array()
            .is_some_and(|items| items.contains(scope))
    };
    if let Some(scopes) = v.get("closedScopes")
        && (!valid_retention_scopes(scopes)
            || !scopes.as_array().is_some_and(|a| a.iter().all(requested)))
    {
        return false;
    }
    if let Some(b) = v.get("relationshipBoundaries") {
        let Some(bounds) = b.as_array() else {
            return false;
        };
        let mut seen = HashSet::new();
        if bounds.len() > 100
            || !bounds.iter().all(|item| {
                let key = s(item, "scopeId");
                exact(item, &["scopeId", "boundaryAt"], &[])
                    && requested(&item["scopeId"])
                    && hash(key)
                    && seen.insert(key)
                    && n(item, "boundaryAt") > 0
            })
        {
            return false;
        }
    }
    let mut previous = n(data, "after");
    for row in rows {
        let seq = n(row, "sequence");
        if !message(row, MAX_EVENT_PACKET_LENGTH)
            || (row["senderPubKey"] != owner && row["recipientPubKey"] != owner)
            || seq <= previous
        {
            return false;
        }
        previous = seq;
    }
    integer(&v["nextCursor"]) == Some(previous)
}

pub fn valid_response(action: &str, v: &Value, data: &Value, owner: &str) -> bool {
    if v["success"] == false {
        let error = s(v, "error");
        return text(&v["error"], 1000, false)
            && !error.chars().any(|c| c < ' ' || c == '<' || c == '>')
            && v.get("retryAfterMs")
                .is_none_or(|v| integer(v).is_some_and(|ms| (1..=120_000).contains(&ms)));
    }
    if v["success"] != true {
        return false;
    }
    match action {
        "keys:read" => v.get("bundle").is_some_and(|b| {
            b.is_null() || (b.is_object() && data.is_object() && b["address"] == data["address"])
        }),
        "signal:read" => v.get("signal").is_some_and(|signal| {
            signal.is_null() || packet(&signal["encryptedData"], MAX_SIGNAL_PACKET_LENGTH)
        }),
        "event:sync" => feed(v, data, owner),
        "message:inbox" | "message:list" => {
            v["messages"].as_array().is_some_and(|a| {
                a.len() <= MESSAGE_PAGE_SIZE && a.iter().all(|m| message(m, MAX_PACKET_LENGTH))
            }) && v.get("nextCursor").is_some_and(|c| {
                c.is_null()
                    || (integer(&c["createdAt"]).is_some_and(|t| t >= 0)
                        && id(s(c, "id"))
                        && (action != "message:inbox" || public_key(s(c, "senderPubKey"))))
            })
        }
        "keys:publish" | "message:send" | "message:ack" | "signal:send" | "event:send"
        | "identity:retire" => true,
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn closed_scopes_and_rows_are_request_bound() {
        let owner = format!("04{}", "a".repeat(128));
        let scope = "f".repeat(64);
        let data = json!({"after":7,"retentionScopes":[scope]});
        let mut v = json!({"success":true,"nextCursor":10,"hasMore":false,"messages":[{
            "id":"1326a622-a615-4c60-b661-8bdd83e721c6","senderPubKey":owner,
            "recipientPubKey":owner,"encryptedData":"A".repeat(32),"sequence":10,"createdAt":0}],
            "closedScopes":[scope],"relationshipBoundaries":[{"scopeId":scope,"boundaryAt":1}]});
        let valid = |v: &Value| valid_response("event:sync", v, &data, &owner);
        assert!(valid(&v));
        assert!(!valid_response("event:sync", &v, &data, "someone else"));
        v["messages"][0]["sequence"] = json!(7);
        assert!(!valid(&v));
        v["messages"][0]["sequence"] = json!(10);
        v["closedScopes"] = json!(["e".repeat(64)]);
        assert!(!valid(&v));
        v["closedScopes"] = json!([]);
        v["relationshipBoundaries"] =
            json!([{"scopeId":scope,"boundaryAt":1},{"scopeId":scope,"boundaryAt":1}]);
        assert!(!valid(&v));
    }
}
