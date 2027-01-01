//! Transport, audience and signature checks for messaging events. Specialized
//! payload schemas (media, profiles, community state) are checked by their
//! owners before the client accepts an event.
use crate::{events, protocol::*};
use serde_json::Value as V;
use std::collections::HashSet;

fn has(keys: &V, key: &str) -> bool {
    keys.as_array().is_some_and(|a| a.iter().any(|m| m == key))
}
fn current(v: &V, now: i64) -> bool {
    integer(v).is_some_and(|t| t > 0 && t <= now.saturating_add(AUTH_WINDOW_MS))
}
pub fn group(g: &V, now: i64) -> bool {
    let admin = s(g, "admin");
    let members = &g["members"];
    if !valid_group_address(s(g, "id"))
        || !text(&g["name"], 80, false)
        || !public_key(admin)
        || !unique_keys(members, 20)
        || !has(members, admin)
        || n(g, "epoch") < 1
        || !current(&g["updatedAt"], now)
        || !lower_hex(s(g, "signature"), 128)
    {
        return false;
    }
    if g["protocol"] == 2 {
        let (Some(admissions), Some(consumed)) = (
            g["admissions"].as_array(),
            g["consumedInvitations"].as_array(),
        ) else {
            return false;
        };
        if admissions.len() > 20
            || !g["legacyMembers"].as_array().is_some_and(Vec::is_empty)
            || consumed.len() > 512
            || !consumed.iter().all(|v| v.as_str().is_some_and(id))
            || g.get("deleted").is_some_and(|x| !x.is_boolean())
        {
            return false;
        }
        let mut joined = HashSet::new();
        for acceptance in admissions {
            let i = &acceptance["invitation"];
            if i["groupId"] != g["id"]
                || i["admin"] != admin
                || !consumed.contains(&i["id"])
                || !joined.insert(s(i, "invitee"))
                || !valid_group_acceptance(acceptance, now)
            {
                return false;
            }
        }
        if !members.as_array().is_some_and(|a| {
            a.iter()
                .all(|m| m == admin || m.as_str().is_some_and(|k| joined.contains(k)))
        }) {
            return false;
        }
    } else if [
        "protocol",
        "admissions",
        "legacyMembers",
        "consumedInvitations",
        "deleted",
    ]
    .iter()
    .any(|k| g.get(k).is_some())
    {
        return false;
    }
    verify_signature(&events::group_text(g), s(g, "signature"), admin)
}

fn invitation(e: &V, kind: &str, now: i64) -> bool {
    let p = &e["payload"];
    let i = match kind {
        "group-invite" => {
            let preview = &p["groupInvitation"];
            if !exact(
                preview,
                &["invitation", "name", "memberCount"],
                &["migration"],
            ) || !text(&preview["name"], 80, false)
                || !(1..=20).contains(&n(preview, "memberCount"))
                || preview.get("migration").is_some_and(|m| m != true)
            {
                return false;
            }
            &preview["invitation"]
        }
        "group-accept" => {
            let a = &p["groupAcceptance"];
            if !valid_group_acceptance(a, now) {
                return false;
            }
            &a["invitation"]
        }
        _ => &p["invitation"],
    };
    let (sender, receiver) = if matches!(kind, "group-invite" | "group-revoke") {
        ("admin", "invitee")
    } else {
        ("invitee", "admin")
    };
    e["group"].is_null()
        && i["groupId"] == e["conversationId"]
        && e["author"] == i[sender]
        && e["recipients"][0] == i[receiver]
        && e["recipients"].as_array().is_some_and(|a| a.len() == 1)
        && valid_group_invitation(i, now)
}

fn audience(e: &V, kind: &str, now: i64) -> bool {
    let cid = s(e, "conversationId");
    let author = s(e, "author");
    let g = &e["group"];
    let p = &e["payload"];
    let to = &e["recipients"];
    let direct = g.is_null() && public_key(cid);
    if e.get("route").is_some()
        && (e["route"] != "direct-only"
            || !direct
            || cid == author
            || !matches!(
                kind,
                "message"
                    | "private-message"
                    | "private-settings"
                    | "private-destroy"
                    | "receipt"
                    | "attachment"
                    | "attachment-chunk"
                    | "plugin-capabilities"
            )
            || (kind == "attachment"
                && (!p["attachment"].is_object()
                    || !p["attachment"]["remote"].is_null()
                    || n(&p["attachment"], "size") > 2 * 1024 * 1024))
            || (kind == "attachment-chunk"
                && n(p, "index") >= (2_i64 * 1024 * 1024 + 30719) / 30720))
    {
        return false;
    }
    match kind {
        "community" => return g.is_null(),
        "group-invite" | "group-accept" | "group-revoke" | "group-decline" => {
            return invitation(e, kind, now);
        }
        "private-message" | "private-settings" | "private-destroy" | "plugin-capabilities" => {
            if !direct || author == cid {
                return false;
            }
            if kind == "private-message"
                && !(1..=86_400_000).contains(&(n(p, "expiresAt") - n(e, "timestamp")))
            {
                return false;
            }
            if kind == "private-destroy" && n(p, "destroyBefore") > n(e, "timestamp") {
                return false;
            }
        }
        "profile" if !direct || (p["profile"]["type"] == "sync") != (author == cid) => {
            return false;
        }
        _ => {}
    }
    if valid_group_address(cid) {
        if g["id"] != cid || !group(g, now) {
            return false;
        }
        let Some(members) = g["members"].as_array() else {
            return false;
        };
        if matches!(kind, "group" | "group-dissolve") {
            return g["admin"] == author
                && (kind != "group-dissolve" || (g["protocol"] == 2 && g["deleted"] == true))
                && members
                    .iter()
                    .all(|m| m == author || m.as_str().is_some_and(|k| has(to, k)));
        }
        if g["deleted"] == true || !has(&g["members"], author) {
            return false;
        }
        if members.len() == 1 {
            return to
                .as_array()
                .is_some_and(|a| a.len() == 1 && a[0] == author);
        }
        return to.as_array().is_some_and(|a| {
            a.len() + 1 == members.len() && a.iter().all(|m| m != author && members.contains(m))
        });
    }
    direct
        && !matches!(kind, "group" | "group-dissolve" | "leave")
        && to.as_array().is_some_and(|a| a.len() == 1 && a[0] == cid)
}

/// Call only after validating the specific payload schema. A community also
/// needs the independent community governance check on this same event.
pub fn signed_event(e: &V, transport: &V, now: i64) -> bool {
    let author = s(e, "author");
    let kind = s(e, "kind");
    if e["version"] != 3
        || !id(s(e, "id"))
        || !public_key(author)
        || !e["payload"].is_object()
        || !unique_keys(&e["recipients"], 40)
        || e["recipients"][0].is_null()
        || !current(&e["timestamp"], now)
        || !lower_hex(s(e, "signature"), 128)
        || !matches!(
            kind,
            "message"
                | "poll"
                | "edit"
                | "vote"
                | "pin"
                | "receipt"
                | "attachment"
                | "attachment-chunk"
                | "community"
                | "group"
                | "leave"
                | "group-dissolve"
                | "group-invite"
                | "group-accept"
                | "group-decline"
                | "group-revoke"
                | "private-message"
                | "private-settings"
                | "private-destroy"
                | "profile"
                | "plugin-capabilities"
        )
    {
        return false;
    }
    if !transport.is_null()
        && (transport["senderPubKey"] != author
            || transport["id"] != e["id"]
            || !has(&e["recipients"], s(transport, "recipientPubKey")))
    {
        return false;
    }
    js_json(e).encode_utf16().count() <= 60000
        && audience(e, kind, now)
        && verify_signature(&events::event_text(e), s(e, "signature"), author)
}
