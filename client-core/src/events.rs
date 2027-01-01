//! Sign the same fields in the same order as existing devices, including the
//! optional route suffix and both historical group protocols.
use crate::protocol;
use serde_json::{Map, Value, json};

pub fn event_text(e: &Value) -> String {
    let mut fields = vec![json!("serotine:event:v3")];
    for name in [
        "id",
        "author",
        "conversationId",
        "recipients",
        "timestamp",
        "kind",
        "payload",
        "group",
    ] {
        fields.push(e[name].clone());
    }
    if !protocol::s(e, "route").is_empty() {
        fields.push(e["route"].clone());
    }
    protocol::js_json(&Value::Array(fields))
}

pub fn group_text(g: &Value) -> String {
    let current = g["protocol"] == 2;
    let mut fields = vec![json!(if current {
        "serotine:group:v4"
    } else {
        "serotine:group:v3"
    })];
    for name in ["id", "name", "admin", "members", "epoch", "updatedAt"] {
        fields.push(g[name].clone());
    }
    if current {
        for name in ["admissions", "legacyMembers", "consumedInvitations"] {
            fields.push(if g[name].is_null() {
                json!([])
            } else {
                g[name].clone()
            });
        }
        fields.push(if g["deleted"].is_null() {
            json!(false)
        } else {
            g["deleted"].clone()
        });
    }
    protocol::js_json(&Value::Array(fields))
}

/// The caller supplies only authenticated private-destroy controls. Ignore
/// legacy and group records, forged recipients, and future cutoffs.
pub fn destroy_cutoffs(owner: &str, controls: &[Value]) -> Value {
    let mut cutoffs = Map::new();
    for record in controls {
        let e = &record["event"];
        let from = protocol::s(e, "author");
        let to = protocol::s(e, "conversationId");
        if record["legacy"] == true
            || e["kind"] != "private-destroy"
            || !e["group"].is_null()
            || from == to
            || !protocol::public_key(from)
            || !protocol::public_key(to)
            || e["recipients"] != json!([to])
            || (from != owner && to != owner)
        {
            continue;
        }
        let Some(cutoff) = protocol::integer(&e["payload"]["destroyBefore"]) else {
            continue;
        };
        if cutoff < 1 || cutoff > protocol::n(e, "timestamp") {
            continue;
        }
        let peer = if from == owner { to } else { from };
        let current = cutoffs.get(peer).and_then(Value::as_i64).unwrap_or(0);
        cutoffs.insert(peer.to_owned(), Value::from(current.max(cutoff)));
    }
    Value::Object(cutoffs)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn conversation_and_route_binding() {
        let mut event = json!({"id":"i","author":"a","conversationId":"b","recipients":["b"],"timestamp":1,"kind":"message","payload":{"text":"x"}});
        assert_eq!(
            event_text(&event),
            r#"["serotine:event:v3","i","a","b",["b"],1,"message",{"text":"x"},null]"#
        );
        event["route"] = json!("direct-only");
        assert!(event_text(&event).ends_with(r#",null,"direct-only"]"#));
        let g = json!({"protocol":2,"id":"g","admin":"a","members":["a"],"name":"N","epoch":1,"updatedAt":2});
        assert_eq!(
            group_text(&g),
            r#"["serotine:group:v4","g","N","a",["a"],1,2,[],[],[],false]"#
        );
    }
}
