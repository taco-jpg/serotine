//! Hosted endpoint policy over metadata. No stored credentials, conversation
//! bodies or journal contents are needed to decide visibility.
use crate::protocol::{integer, n, s};
use serde_json::{Value as V, json};
fn has(a: &V, k: &str) -> bool {
    a.as_array()
        .is_some_and(|a| a.iter().any(|value| value == k))
}
fn mode<'a>(c: &'a V, p: &'a V) -> &'a str {
    p["notifications"][s(c, "id")]
        .as_str()
        .unwrap_or_else(|| s(c, "notificationMode"))
}
pub fn version(data: &V) -> Option<String> {
    let (c, p, bot, owner) = (
        &data["chat"],
        &data["prefs"],
        s(data, "bot"),
        s(data, "owner"),
    );
    let cid = s(c, "id");
    if cid.is_empty()
        || owner.is_empty()
        || bot.is_empty()
        || bot == owner
        || cid == bot
        || ["request", "blocked", "archived"]
            .iter()
            .any(|k| c[k] == true)
        || n(c, "privateTtlSeconds") != 0
        || ["archived", "blocked", "closedRetention", "directOnly"]
            .iter()
            .any(|k| has(&p[k], cid))
        || mode(c, p) == "muted"
        || !has(&c["members"], bot)
    {
        return None;
    }
    let group = &c["group"];
    match s(c, "kind") {
        "direct"
            if !cid.starts_with("group:")
                && group.is_null()
                && c["invitation"] != true
                && has(&p["accepted"], cid)
                && has(&c["members"], cid) =>
        {
            Some(format!("direct:{}", n(&p["relationshipBoundaries"], cid)))
        }
        "group"
            if group["protocol"] == 2
                && group["deleted"] != true
                && !has(&p["terminatedGroups"], cid)
                && has(&c["members"], owner) =>
        {
            let current = c["members"].as_array()?;
            let signed = group["members"].as_array()?;
            let signature = group["signature"].as_str()?;
            if signature.is_empty()
                || signed.len() != current.len()
                || !signed.iter().all(|member| current.contains(member))
                || current
                    .iter()
                    .any(|member| member.as_str().is_none_or(|x| has(&p["blocked"], x)))
            {
                return None;
            }
            Some(format!("group:{signature}"))
        }
        _ => None,
    }
}
pub fn eligible(data: &V, now: i64) -> bool {
    let (c, p, bot, owner) = (
        &data["chat"],
        &data["prefs"],
        s(data, "bot"),
        s(data, "owner"),
    );
    let (g, e, m) = (&data["grant"], &data["event"], &data["message"]);
    let Some(ver) = version(data) else {
        return false;
    };
    let Some(at) = integer(&e["timestamp"]) else {
        return false;
    };
    let Some(received) = integer(&data["receivedAt"]) else {
        return false;
    };
    let from = s(e, "author");
    let cutoff = now.saturating_sub(7 * 86_400_000);
    if g["version"] != ver
        || n(g, "readyAt") <= 0
        || data["local"] == true
        || data["legacy"] == true
        || n(data, "sequence") <= 0
        || received <= n(g, "readyAt").max(n(g, "since"))
        || received < cutoff
        || at < cutoff
        || from == bot
        || has(&p["blocked"], from)
        || e["kind"] != "message"
        || data["excluded"] != false
        || !has(&e["recipients"], bot)
        || m["delivery"] != "received"
        || m["senderPubKey"] != from
        || m["id"] != e["id"]
        || data["sameText"] != true
        || m["conversationId"] != c["id"]
    {
        return false;
    }
    if c["kind"] == "direct" {
        if !e["group"].is_null()
            || e["conversationId"] != bot
            || e["author"] != c["id"]
            || e["recipients"].as_array().is_none_or(|r| r.len() != 1)
        {
            return false;
        }
    } else if e["conversationId"] != c["id"]
        || e["group"]["signature"] != c["group"]["signature"]
        || !has(&e["group"]["members"], owner)
        || !has(&e["group"]["members"], bot)
        || !has(&c["members"], from)
    {
        return false;
    }
    mode(c, p) == "all" || (mode(c, p) == "mentions" && has(&e["mentions"], bot))
}
pub fn reserve(attempts: &V, cid: &str, now: i64) -> Option<V> {
    let mut recent = Vec::new();
    let (mut minute, mut chat) = (0, 0);
    for item in attempts.as_array()? {
        let at = integer(&item["at"])?;
        if at > now {
            return None;
        }
        if at <= now.saturating_sub(3_600_000) {
            continue;
        }
        if at > now.saturating_sub(60_000) {
            minute += 1;
            if item["cid"] == cid {
                chat += 1
            }
        }
        recent.push(item.clone());
        if recent.len() >= 60 || minute >= 10 || chat >= 4 {
            return None;
        }
    }
    recent.push(json!({"cid":cid,"at":now}));
    Some(V::Array(recent))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn refuse_clock_regression_and_preserve_rate_windows() {
        let mut state = json!([]);
        for _ in 0..4 {
            state = reserve(&state, "a", 1000).unwrap()
        }
        assert!(reserve(&state, "a", 1001).is_none());
        assert!(reserve(&state, "b", 999).is_none());
        assert!(reserve(&state, "b", 1001).is_some());
        assert!(reserve(&state, "a", 61_000).is_some());
        assert_eq!(
            reserve(&state, "a", 3_601_000)
                .unwrap()
                .as_array()
                .unwrap()
                .len(),
            1
        );
    }
}
