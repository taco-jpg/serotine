//! Ephemeral call, room, and direct data-channel policy for the client.
//! Peer and room address formats, packet bounds and signed direct signals
//! are the relay's own implementations. No candidate IPs enter the inbox.
use crate::protocol::{id, integer, n, public_key, s, text};
use serde_json::Value;
use serotine_core::{calls, direct, rooms};
use std::collections::{HashMap, HashSet};

fn mode(v: &Value) -> bool {
    matches!(s(v, "mode"), "voice" | "video")
}
fn policy(v: &Value) -> bool {
    matches!(s(v, "policy"), "all" | "relay")
}
fn optional_id(v: &Value) -> bool {
    v.is_null() || v.as_str().is_some_and(id)
}

fn payload(v: &Value, room: bool) -> bool {
    match s(v, "kind") {
        "invite" => !room && mode(v) && policy(v) && v["private"].is_boolean(),
        "accept" => !room && mode(v) && v["private"].is_boolean(),
        "restart" => v.as_object().is_some_and(|obj| obj.len() == 1),
        "offer" | "answer" => {
            v["description"]["type"] == v["kind"] && text(&v["description"]["sdp"], 48_000, true)
        }
        "ice" => {
            let c = &v["candidate"];
            text(&c["candidate"], 8000, true)
                && (c["sdpMid"].is_null() || c["sdpMid"].is_string())
                && (c["sdpMLineIndex"].is_null() || integer(&c["sdpMLineIndex"]).is_some())
        }
        "media-state" => ["muted", "camera", "private"]
            .iter()
            .all(|f| v[f].is_boolean()),
        _ => false,
    }
}
fn session(v: &Value) -> bool {
    id(s(v, "callId"))
        && public_key(s(v, "caller"))
        && public_key(s(v, "recipient"))
        && v["caller"] != v["recipient"]
        && id(s(v, "callerSession"))
        && v.get("recipientSession").is_some_and(optional_id)
        && matches!(s(v, "status"), "ringing" | "active" | "ended")
        && ["createdAt", "inviteExpiresAt", "expiresAt"]
            .iter()
            .all(|k| n(v, k) > 0)
        && v.get("reason").is_some_and(|x| {
            x.is_null()
                || matches!(
                    x.as_str(),
                    Some("ended" | "cancelled" | "declined" | "busy" | "unanswered" | "failed")
                )
        })
        && v["noHistory"].is_boolean()
}
fn participant(v: &Value) -> bool {
    public_key(s(v, "publicKey"))
        && id(s(v, "sessionId"))
        && mode(v)
        && policy(v)
        && n(v, "joinedAt") > 0
        && n(v, "expiresAt") > 0
}
fn state(v: &Value) -> bool {
    let Some(rows) = v["participants"].as_array() else {
        return false;
    };
    let mut keys = HashSet::new();
    rooms::valid_room_id(s(v, "roomId"))
        && n(v, "limit") == rooms::LIMIT
        && rows.len() <= rooms::LIMIT as usize
        && rows
            .iter()
            .all(|p| participant(p) && keys.insert(s(p, "publicKey")))
}

/// Input is the RTCStatsReport projected to identifiers, types and states.
/// Historical nominated pairs are never evidence of the selected route.
fn selected_pair(v: &Value) -> bool {
    let Some(rows) = v.as_array() else {
        return false;
    };
    let mut transport = None;
    let mut by_id = HashMap::new();
    for row in rows {
        let Some(key) = row["id"].as_str() else {
            return false;
        };
        if key.is_empty() || by_id.insert(key, row).is_some() {
            return false;
        }
        if row["type"] == "transport" && transport.replace(row).is_some() {
            return false;
        }
    }
    let Some(t) = transport else { return false };
    let Some(p) = by_id.get(s(t, "selectedCandidatePairId")) else {
        return false;
    };
    p["type"] == "candidate-pair"
        && p["state"] == "succeeded"
        && [
            ("localCandidateId", "local-candidate"),
            ("remoteCandidateId", "remote-candidate"),
        ]
        .iter()
        .all(|(k, kind)| {
            by_id.get(s(p, k)).is_some_and(|row| {
                s(row, "type") == *kind
                    && matches!(s(row, "candidateType"), "host" | "srflx" | "prflx")
            })
        })
}

pub fn check(kind: &str, v: &Value, now: i64) -> bool {
    match kind {
        "payload" => payload(v, false),
        "session" => session(v),
        "signal" => calls::encrypted_signal(v),
        "participant" => participant(v),
        "room-state" => state(v),
        "room-payload" => payload(v, true),
        "room-signal" => rooms::encrypted_signal(v),
        "direct" => direct::valid_signal(v, now),
        "route" => selected_pair(v),
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn require_matching_sdp_and_room_payloads() {
        let mut v = json!({"kind":"offer","description":{"type":"answer","sdp":"v=0"}});
        assert!(!payload(&v, false));
        v["description"]["type"] = json!("offer");
        assert!(payload(&v, true));
        v["description"]["sdp"] = json!("🙂".repeat(24_001));
        assert!(!payload(&v, true));
        let invite = json!({"kind":"invite","mode":"voice","policy":"all","private":false});
        assert!(payload(&invite, false));
        assert!(!payload(&invite, true));
        assert!(!payload(&json!({"kind":"restart","sdp":"x"}), false));
    }

    #[test]
    fn room_identity_cannot_be_counted_twice() {
        let user = format!("04{}", "a".repeat(128));
        let uid = "11111111-2222-4333-8444-555555555555";
        let p = json!({"publicKey":user,"sessionId":uid,"mode":"video","policy":"all","joinedAt":1,"expiresAt":2});
        let mut v =
            json!({"roomId":format!("group:{uid}:admin:{user}"),"participants":[p],"limit":8});
        assert!(state(&v));
        v["participants"] = json!([p, p]);
        assert!(!state(&v));
    }
}
