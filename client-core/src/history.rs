//! Merge local and imported deletion records. Preserve group authority and
//! checkpoints even if the other device has a newer deletion timestamp.
use serde_json::{Map, Value};
use std::collections::{HashMap, HashSet};

fn union(first: &Value, second: &Value, field: &str) -> Value {
    let mut seen = HashSet::new();
    let mut out = vec![];
    for item in [first, second]
        .into_iter()
        .filter_map(|row| row[field].as_array())
        .flatten()
    {
        if let Some(key) = item.as_str() {
            if seen.insert(key) {
                out.push(item.clone());
            }
        }
    }
    Value::Array(out)
}

fn checkpoints(remote: &Value, local: &Value) -> Value {
    let mut indices = HashMap::new();
    let mut out = vec![];
    for check in [remote, local]
        .into_iter()
        .filter_map(|x| x["groupEvents"].as_array())
        .flatten()
    {
        if let Some(key) = check["key"].as_str() {
            let i = *indices.entry(key).or_insert(out.len());
            if i == out.len() {
                out.push(check.clone());
            } else {
                out[i] = check.clone();
            }
        }
    }
    Value::Array(out)
}

fn combine(remote: &Value, local: &Value) -> Value {
    if local.is_null() {
        return remote.clone();
    }
    if remote.is_null() {
        return local.clone();
    }
    let mut out = if local["deletedAt"].as_u64() >= remote["deletedAt"].as_u64() {
        local
    } else {
        remote
    }
    .clone();
    for key in ["eventKeys", "attachmentIds"] {
        out[key] = union(remote, local, key);
    }
    let (a, b) = (&local["group"], &remote["group"]);
    let group = if a.is_object()
        && (!b.is_object()
            || a["admin"] != b["admin"]
            || a["epoch"].as_u64() >= b["epoch"].as_u64())
    {
        a
    } else {
        b
    };
    if group.is_object() {
        out["group"] = group.clone();
        let same = |row: &Value| row["group"]["signature"] == group["signature"];
        out["leftMembers"] = union(
            if same(local) { local } else { &Value::Null },
            if same(remote) { remote } else { &Value::Null },
            "leftMembers",
        );
    }
    out
}

pub fn merge(remote: &Value, local: &Value, messages: bool) -> crate::Result<Value> {
    let keys = |row: &Value| row.is_object().then_some(()).ok_or("invalid deletion map");
    keys(remote)?;
    keys(local)?;
    let mut out = Map::new();
    for (id, row) in remote
        .as_object()
        .unwrap()
        .iter()
        .chain(local.as_object().unwrap())
    {
        keys(row)?;
        if out.contains_key(id) {
            continue;
        }
        let (remote, local) = (&remote[id], &local[id]);
        let mut merged = combine(remote, local);
        if messages {
            for field in ["messageIds", "attachmentKeys", "legacyKeys"] {
                merged[field] = union(remote, local, field);
            }
            merged["groupEvents"] = checkpoints(remote, local);
        }
        out.insert(id.clone(), merged);
    }
    Ok(Value::Object(out))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn imported_marker_cannot_replace_admin() {
        let a = json!({"g":{"group":{"admin":"A","signature":"local","epoch":1},"deletedAt":6,"eventKeys":["a"],"leftMembers":["B"]}});
        let b = json!({"g":{"group":{"admin":"B","signature":"remote","epoch":9},"deletedAt":7,"eventKeys":["a","b"],"leftMembers":["A"]}});
        let result = merge(&b, &a, true).unwrap();
        assert_eq!(result["g"]["group"], a["g"]["group"]);
        assert_eq!(result["g"]["deletedAt"], 7);
        assert_eq!(result["g"]["eventKeys"], json!(["a", "b"]));
        assert_eq!(result["g"]["leftMembers"], json!(["B"]));
    }
}
