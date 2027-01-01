//! Projection of already verified, immutable v3 events into a device's inbox.
//! Never accept unsigned network data here. Body text, files, profile photos and
//! private payloads remain on the host. Source indices bind them to the result.
use crate::protocol::{n, s, valid_group_address};
use serde_json::{Map, Value as V, json};
use std::collections::{HashMap, HashSet};

type Dict = Map<String, V>;
type Set = HashSet<String>;

fn list(v: &V) -> &[V] {
    v.as_array().map_or(&[], Vec::as_slice)
}
fn strings(v: &V) -> impl Iterator<Item = &str> {
    list(v).iter().filter_map(V::as_str)
}
fn contains(v: &V, key: &str) -> bool {
    strings(v).any(|k| k == key)
}
fn visible(kind: &str) -> bool {
    matches!(kind, "message" | "attachment" | "poll" | "private-message")
}
fn conversation<'a>(e: &'a V, owner: &str) -> &'a str {
    let cid = s(e, "conversationId");
    if s(e, "author") == owner || valid_group_address(cid) {
        cid
    } else {
        s(e, "author")
    }
}
fn snapshot<'a>(data: &'a V, e: &'a V) -> crate::Result<&'a V> {
    let g = &e["group"];
    if g.is_null() || g.is_object() {
        return Ok(g);
    }
    let index = g
        .as_u64()
        .and_then(|n| usize::try_from(n).ok())
        .ok_or("invalid snapshot index")?;
    list(&data["snapshots"])
        .get(index)
        .filter(|v| v.is_object())
        .ok_or("missing group snapshot")
}

fn deleted(row: &V, cid: &str, prefs: &V) -> bool {
    let e = &row["event"];
    if matches!(
        s(e, "kind"),
        "group" | "leave" | "private-settings" | "private-destroy"
    ) {
        return false;
    }
    let chat = &prefs["deleted"][cid];
    let msg = &prefs["deletedMessages"][cid];
    let p = &e["payload"];
    let id = p["attachmentId"]
        .as_str()
        .or_else(|| p["attachment"]["id"].as_str());
    (!chat.is_null()
        && (n(e, "timestamp") <= n(chat, "deletedAt")
            || contains(&chat["eventKeys"], s(row, "key"))
            || id.is_some_and(|x| contains(&chat["attachmentIds"], x))))
        || (!msg.is_null()
            && (contains(&msg["eventKeys"], s(row, "key"))
                || contains(&msg["messageIds"], s(e, "id"))
                || contains(&msg["messageIds"], s(p, "targetId"))
                || id.is_some_and(|x| {
                    contains(&msg["attachmentKeys"], &json!([e["author"], x]).to_string())
                })))
}
// Hold only the exact single-destination relay failure. Runtime and
// persisted records share this check, including the original pre-marker text.
const NO_BINDING: &str = "This relay returned no post-quantum keys for this address. Compare the address and relay with the receiving device under Security → Check key registration.";
const OLD_NO_BINDING: &str =
    "This contact has no post-quantum keys yet. Ask them to open the updated app, then retry.";
pub fn held_for_keys(row: &V, owner: &str) -> bool {
    let event = &row["event"];
    let peer = s(event, "conversationId");
    if row["local"] != true
        || row["legacy"] == true
        || event["author"] != owner
        || event["route"] == "direct-only"
        || peer == owner
        || !crate::protocol::public_key(peer)
        || list(&event["recipients"]).len() != 1
        || event["recipients"][0] != peer
        || contains(&row["delivered"], peer)
    {
        return false;
    }
    let prefix = format!("{}…{}: ", &peer[..8], &peer[peer.len() - 6..]);
    match s(row, "error").strip_prefix(&prefix) {
        Some(NO_BINDING) => row["missingPeerKey"] == true,
        Some(OLD_NO_BINDING) => true,
        _ => false,
    }
}

fn delivery(row: &V) -> &'static str {
    let e = &row["event"];
    let direct = e["route"] == "direct-only";
    if row["local"] != true {
        return "received";
    }
    if strings(&e["recipients"]).all(|id| contains(&row["delivered"], id)) {
        if direct { "delivered" } else { "sent" }
    } else if direct || !s(row, "error").is_empty() {
        "failed"
    } else {
        "pending"
    }
}

fn successor(old: &V, new: &V) -> bool {
    if old["admin"] != new["admin"] || n(new, "epoch") < n(old, "epoch") {
        return false;
    }
    if new["epoch"] == old["epoch"] {
        // Value equality alone discards the order of the signed JSON fields.
        return crate::protocol::js_json(new) == crate::protocol::js_json(old);
    }
    let v2 = old["protocol"] == 2;
    let legacy = if v2 {
        &old["legacyMembers"]
    } else {
        &old["members"]
    };
    if new["protocol"] == 2 && strings(&new["legacyMembers"]).any(|id| !contains(legacy, id)) {
        return false;
    }
    if !v2 {
        return true;
    }
    new["protocol"] == 2
        && strings(&old["consumedInvitations"]).all(|id| contains(&new["consumedInvitations"], id))
        && list(&new["admissions"]).iter().all(|a| {
            let invite = &a["invitation"];
            contains(&old["members"], s(invite, "invitee"))
                || !contains(&old["consumedInvitations"], s(invite, "id"))
        })
}

#[derive(Default)]
struct Membership {
    groups: Dict,
    left: HashMap<String, Set>,
    terminal: Set,
    consent: Set,
    created: HashMap<String, i64>,
}

enum Access {
    Denied,
    Control,
    Display,
}
impl Membership {
    fn observe(&mut self, e: &V, g: &V, cid: &str, owner: &str) -> Access {
        if g.is_null() {
            return Access::Display;
        }
        let old = self.groups.get(cid);
        if old.is_some_and(|x| !successor(x, g)) {
            return Access::Denied;
        }
        let left = self.left.entry(cid.into()).or_default();
        if old.is_none_or(|x| n(x, "epoch") < n(g, "epoch")) {
            self.groups.insert(cid.into(), g.clone());
            left.clear();
        }
        if g["deleted"] == true {
            left.extend(strings(&g["members"]).map(str::to_owned));
            return Access::Control;
        }
        let admin = s(g, "admin");
        let author = s(e, "author");
        if e["kind"] != "group" {
            let consent = admin == owner
                || self.consent.contains(cid)
                || list(&g["admissions"])
                    .iter()
                    .any(|a| a["invitation"]["invitee"] == owner);
            if !consent
                || !contains(&g["members"], owner)
                || left.contains(author)
                || left.contains(owner)
            {
                return Access::Denied;
            }
        }
        if e["kind"] == "leave" {
            if author == admin {
                left.extend(strings(&g["members"]).map(str::to_owned));
            } else {
                left.insert(author.into());
            }
            return Access::Control;
        }
        self.created.entry(cid.into()).or_insert(n(g, "updatedAt"));
        Access::Display
    }
}

fn checkpoints(prefs: &V, owner: &str, membership: &mut Membership) -> Vec<V> {
    for (cid, d) in prefs["deleted"].as_object().into_iter().flatten() {
        if !d["group"].is_null() {
            membership.groups.insert(cid.clone(), d["group"].clone());
            membership.left.insert(
                cid.clone(),
                strings(&d["leftMembers"]).map(str::to_owned).collect(),
            );
        }
    }
    let mut rows = Vec::new();
    for (cid, d) in prefs["deletedMessages"].as_object().into_iter().flatten() {
        for cp in list(&d["groupEvents"]) {
            rows.push(json!({"key":cp["key"],"receivedAt":cp["receivedAt"],"sequence":cp["sequence"],
                "event":{"kind":"group","author":cp["group"]["admin"],"conversationId":cid,
                    "recipients":[owner],"group":cp["group"],"timestamp":cp["timestamp"],"payload":{}}}));
        }
    }
    rows
}

#[derive(Default)]
struct Chunks {
    indices: HashSet<i64>,
    pending: bool,
    failed: bool,
    error: Option<String>,
}
fn message(index: usize, row: &V, owner: &str, cid: &str) -> V {
    let e = &row["event"];
    let p = &e["payload"];
    let status = if row["legacy"] == true && e["author"] == owner {
        "sent"
    } else {
        delivery(row)
    };
    let mut m = json!({"source":index,"id":e["id"],"conversationId":cid,"senderPubKey":e["author"],
        "timestamp":e["timestamp"],"delivery":status,"pinned":false,"deliveredTo":[],"readBy":[]});
    if !e["route"].is_null() {
        m["route"] = e["route"].clone();
    }
    if !row["error"].is_null() && !held_for_keys(row, owner) {
        m["error"] = row["error"].clone();
    } else if e["route"] == "direct-only" && status == "failed" {
        m["error"] =
            json!("Direct delivery unconfirmed. Retry directly while both people are connected.");
    }
    if !p["replyTo"].is_null() {
        m["replyTo"] = p["replyTo"].clone();
    }
    if e["kind"] == "poll" {
        m["votes"] = json!({});
    }
    if e["kind"] == "private-message" {
        m["private"] = json!(true);
        m["expiresAt"] = p["expiresAt"].clone();
        m["secret"] = json!(p["secret"] == true);
    }
    m
}
fn control(m: &mut V, original: &V, e: &V, index: usize, owner: &str) {
    let author = s(e, "author");
    let p = &e["payload"];
    let public = m["private"] != true;
    match s(e, "kind") {
        "edit"
            if public
                && m["senderPubKey"] == author
                && original["kind"] != "poll"
                && original["payload"]["attachment"].is_null()
                && original["payload"]["shared"] != true
                && n(e, "timestamp") >= n(m, "editedAt") =>
        {
            m["edit"] = json!(index);
            m["editedAt"] = e["timestamp"].clone();
        }
        "pin" if public => m["pinned"] = p["pinned"].clone(),
        "vote"
            if m["votes"].is_object()
                && (0..n(&original["payload"], "optionCount")).contains(&n(p, "option")) =>
        {
            m["votes"][author] = p["option"].clone();
        }
        "receipt" if e["group"].is_null() && m["senderPubKey"] == owner && author != owner => {
            for field in ["deliveredTo", "readBy"] {
                if (field == "deliveredTo" || p["receipt"] == "read")
                    && !contains(&m[field], author)
                    && let Some(recipients) = m[field].as_array_mut()
                {
                    recipients.push(json!(author));
                }
            }
            m["delivery"] = json!(if list(&m["readBy"]).is_empty() {
                "delivered"
            } else {
                "read"
            });
        }
        _ => {}
    }
}

#[derive(Default)]
struct Invitations {
    previews: Dict,
    resolved: Set,
    joining: Set,
}
impl Invitations {
    fn collect(&mut self, e: &V, owner: &str) {
        let p = &e["payload"];
        let preview = &p["groupInvitation"];
        let accepted = &p["groupAcceptance"]["invitation"];
        match s(e, "kind") {
            "group-invite" if preview["invitation"]["invitee"] == owner => {
                self.previews
                    .insert(s(&preview["invitation"], "id").into(), preview.clone());
            }
            "group-accept" if accepted["invitee"] == owner => {
                self.joining.insert(s(accepted, "id").into());
            }
            "group-revoke" | "group-decline" => {
                self.resolved.insert(s(&p["invitation"], "id").into());
            }
            _ => {}
        }
    }
    fn apply(self, chats: &mut Vec<V>, membership: &Membership, prefs: &V, owner: &str, now: i64) {
        for (id, preview) in self.previews {
            let invite = &preview["invitation"];
            let cid = s(invite, "groupId");
            if self.resolved.contains(&id)
                || n(invite, "expiresAt") <= now
                || membership.terminal.contains(cid)
                || contains(&prefs["blocked"], s(invite, "admin"))
            {
                continue;
            }
            let current = chats.iter_mut().find(|c| c["id"] == cid);
            if let Some(c) = current.as_deref() {
                let g = &c["group"];
                if contains(&g["members"], owner)
                    && list(&g["admissions"])
                        .iter()
                        .any(|a| a["invitation"]["id"] == id)
                {
                    continue;
                }
                if g.is_object() && c["request"] == false && contains(&c["members"], owner) {
                    continue;
                }
            }
            let state = if self.joining.contains(&id) {
                "joining"
            } else {
                "pending"
            };
            let pending = json!({"id":cid,"kind":"group","name":preview["name"],"members":[],"unreadCount":0,
                "updatedAt":invite["createdAt"],"activityAt":invite["createdAt"],"notificationMode":"all",
                "blocked":false,"request":true,"archived":false,"invitation":preview,"invitationStatus":state});
            if let Some(c) = current {
                *c = pending;
            } else {
                chats.push(pending);
            }
        }
    }
}

#[derive(Default)]
struct Summary {
    latest: Option<usize>,
    sent: bool,
    unread: usize,
}
fn summary(messages: &[V], owner: &str, prefs: &V) -> HashMap<String, Summary> {
    let mut rows = HashMap::<String, Summary>::new();
    for (i, m) in messages.iter().enumerate() {
        let cid = s(m, "conversationId");
        let row = rows.entry(cid.into()).or_default();
        row.latest = Some(i);
        if m["senderPubKey"] == owner {
            row.sent = true;
        } else if n(m, "timestamp") > n(&prefs["readAt"], cid) {
            row.unread += 1;
        }
    }
    rows
}

#[derive(Default)]
struct Inbox {
    membership: Membership,
    settings: Dict,
    errors: Dict,
    holds: HashMap<String, Vec<V>>,
    invites: Invitations,
}
impl Inbox {
    fn conversations(
        &self,
        data: &V,
        messages: &[V],
        owner: &str,
        include_deleted: bool,
    ) -> Vec<V> {
        let prefs = &data["preferences"];
        let rows = summary(messages, owner, prefs);
        let contacts: HashMap<_, _> = list(&data["contacts"])
            .iter()
            .map(|c| (s(c, "pub"), s(c, "alias")))
            .collect();
        let membership = &self.membership;
        let mut ids = Set::from([owner.into()]);
        ids.extend(contacts.keys().map(|k| (*k).to_owned()));
        ids.extend(membership.groups.keys().cloned());
        ids.extend(self.settings.keys().cloned());
        ids.extend(self.errors.keys().cloned());
        ids.extend(self.holds.keys().cloned());
        ids.extend(strings(&prefs["accepted"]).map(str::to_owned));
        ids.extend(rows.keys().cloned());
        let mut chats = Vec::new();
        for id in ids {
            let g = membership.groups.get(&id);
            if valid_group_address(&id) && g.is_none() {
                continue;
            }
            if !include_deleted && !prefs["deleted"][&id].is_null() && !rows.contains_key(&id) {
                continue;
            }
            let row = rows.get(&id);
            let latest = row.and_then(|r| r.latest);
            let at = latest
                .map(|i| n(&messages[i], "timestamp"))
                .or_else(|| membership.created.get(&id).copied())
                .unwrap_or(0);
            let terminal = membership.terminal.contains(&id);
            let known = id == owner
                || contacts.contains_key(id.as_str())
                || contains(&prefs["accepted"], &id)
                || row.is_some_and(|r| r.sent)
                || g.is_some_and(|group| group["admin"] == owner);
            let blocked = contains(&prefs["blocked"], &id)
                || g.is_some_and(|group| contains(&prefs["blocked"], s(group, "admin")));
            let (kind, name, members) = if let Some(group) = g {
                let members: Vec<_> = strings(&group["members"])
                    .filter(|x| {
                        !terminal && !membership.left.get(&id).is_some_and(|l| l.contains(*x))
                    })
                    .collect();
                ("group", s(group, "name").to_owned(), json!(members))
            } else if id == owner {
                ("self", "You".into(), json!([owner]))
            } else {
                let alias = contacts.get(id.as_str()).copied().unwrap_or("");
                let name = if alias.is_empty() {
                    format!(
                        "{}…{}",
                        id.get(..8).unwrap_or(&id),
                        id.get(id.len().saturating_sub(6)..).unwrap_or(&id)
                    )
                } else {
                    alias.into()
                };
                ("direct", name, json!([owner, id]))
            };
            let mut chat = json!({"id":id,"kind":kind,"name":name,"members":members,"unreadCount":if blocked{0}else{row.map_or(0,|r|r.unread)},
                "updatedAt":at,"activityAt":at,"notificationMode":prefs["notifications"][&id].as_str().unwrap_or("all"),
                "blocked":blocked,"request":!known && !blocked && !terminal,"archived":contains(&prefs["archived"],&id)});
            if let Some(i) = latest {
                chat["latest"] = json!(i);
                if messages[i]["private"] == true {
                    chat["preview"] = json!(if messages[i]["secret"] == true {
                        "Access key"
                    } else {
                        "Private message"
                    });
                }
            }
            if let Some(group) = g {
                chat["group"] = group.clone();
            }
            if let Some(held) = self.holds.get(&id) {
                chat["heldForKeys"] = json!(held);
            }
            if let Some(err) = self.errors.get(&id).filter(|v| v.is_string()) {
                chat["sendError"] = err.clone();
            }
            if let Some(e) = self.settings.get(&id) {
                chat["privateTtlSeconds"] = e["payload"]["ttlSeconds"].clone();
            }
            chats.push(chat);
        }
        chats.sort_by(|a, b| {
            n(b, "updatedAt")
                .cmp(&n(a, "updatedAt"))
                .then_with(|| s(a, "id").cmp(s(b, "id")))
        });
        chats
    }
}

/// The index of a row is local to this single call. Returns no borrowed host
/// objects, and replaces the caller's authorized set only on success.
pub fn reduce(data: &V, now: i64, include_deleted: bool) -> crate::Result<V> {
    let owner = data["owner"].as_str().ok_or("missing owner")?;
    let records = data["records"].as_array().ok_or("missing records")?;
    let prefs = &data["preferences"];
    let mut inbox = Inbox::default();
    let membership = &mut inbox.membership;
    for field in ["terminatedGroups", "closedRetention"] {
        membership
            .terminal
            .extend(strings(&prefs[field]).map(str::to_owned));
    }
    membership
        .consent
        .extend(strings(&prefs["accepted"]).map(str::to_owned));
    let mut private = HashSet::new();
    for row in records {
        let e = &row["event"];
        let group = snapshot(data, e)?;
        inbox.invites.collect(e, owner);
        if group["deleted"] == true && e["author"] == group["admin"] {
            membership.terminal.insert(s(group, "id").into());
        }
        if e["author"] == owner && visible(s(e, "kind")) {
            membership.consent.insert(s(e, "conversationId").into());
        }
        if e["kind"] == "private-message" {
            private.insert((conversation(e, owner), s(e, "id")));
        }
    }
    let cutoffs = crate::events::destroy_cutoffs(owner, records);
    let extra = checkpoints(prefs, owner, membership);
    let mut ordered: Vec<_> = records.iter().chain(&extra).enumerate().collect();
    ordered.sort_by(|(_, a), (_, b)| {
        let by_sequence = if n(a, "sequence") > 0 && n(b, "sequence") > 0 {
            n(a, "sequence").cmp(&n(b, "sequence"))
        } else {
            std::cmp::Ordering::Equal
        };
        n(a, "receivedAt")
            .cmp(&n(b, "receivedAt"))
            .then(by_sequence)
            .then_with(|| n(&a["event"], "timestamp").cmp(&n(&b["event"], "timestamp")))
            .then_with(|| s(a, "key").cmp(s(b, "key")))
    });
    let mut authorized = Vec::new();
    let mut controls = Vec::new();
    let mut messages = HashMap::new();
    let mut chunks = HashMap::<_, Chunks>::new();
    for (index, row) in ordered {
        let e = &row["event"];
        let p = &e["payload"];
        let kind = s(e, "kind");
        let cid = conversation(e, owner);
        let author = s(e, "author");
        let group = snapshot(data, e)?;
        let invitation = matches!(
            kind,
            "group-invite" | "group-accept" | "group-decline" | "group-revoke"
        );
        if invitation {
            if row["local"] != true || author != owner {
                continue;
            }
        } else {
            if matches!(kind, "community" | "profile" | "plugin-capabilities")
                || (kind == "receipt" && valid_group_address(cid))
                || deleted(row, cid, prefs)
                || (author != owner && contains(&prefs["blocked"], author))
            {
                continue;
            }
            if matches!(
                kind,
                "private-message" | "private-settings" | "private-destroy"
            ) && (row["legacy"] == true
                || !e["group"].is_null()
                || e["conversationId"] == author
                || (author != owner
                    && (e["conversationId"] != owner || !contains(&e["recipients"], owner))))
            {
                continue;
            }
            if kind == "private-message"
                && (crate::protocol::integer(&p["expiresAt"]).is_none_or(|x| x <= now)
                    || n(e, "timestamp") <= n(&cutoffs, cid))
            {
                continue;
            }
            if matches!(membership.observe(e, group, cid, owner), Access::Denied) {
                continue;
            }
        }
        authorized.push(&row["key"]);
        let status = delivery(row);
        let held = status == "failed" && held_for_keys(row, owner);
        if held {
            inbox
                .holds
                .entry(cid.to_owned())
                .or_default()
                .push(e["id"].clone());
        } else if status == "failed" {
            inbox.errors.insert(cid.into(), row["error"].clone());
        }
        if invitation || group["deleted"] == true {
            continue;
        }
        match kind {
            "group" | "group-dissolve" | "leave" | "private-destroy" => {}
            "private-settings" => {
                if inbox.settings.get(cid).is_none_or(|old| {
                    (n(e, "timestamp"), s(e, "id")) > (n(old, "timestamp"), s(old, "id"))
                }) {
                    inbox.settings.insert(cid.into(), e.clone());
                }
            }
            "attachment-chunk" if author == owner => {
                let ch = chunks.entry((cid, s(p, "attachmentId"))).or_default();
                ch.indices.insert(n(p, "index"));
                if status == "failed" && !ch.failed {
                    ch.failed = true;
                    if !held {
                        ch.error = row["error"].as_str().map(str::to_owned);
                    }
                }
                ch.pending |= status == "pending";
            }
            k if visible(k) => {
                messages
                    .entry((cid, s(e, "id")))
                    .or_insert_with(|| message(index, row, owner, cid));
            }
            "edit" | "vote" | "pin" | "receipt" => controls.push((index, cid, e)),
            _ => {}
        }
    }
    for (index, cid, e) in controls {
        if let Some(m) = messages.get_mut(&(cid, s(&e["payload"], "targetId"))) {
            let original = &records[n(m, "source") as usize]["event"];
            control(m, original, e, index, owner);
        }
    }
    let mut output: Vec<_> = messages.into_values().collect();
    for m in &mut output {
        let cid = s(m, "conversationId").to_owned();
        if private.contains(&(cid.as_str(), s(m, "replyTo")))
            && let Some(obj) = m.as_object_mut()
        {
            obj.remove("replyTo");
        }
        let attachment = &records[n(m, "source") as usize]["event"]["payload"]["attachment"];
        if !attachment.is_null() && attachment["remote"] != true && m["senderPubKey"] == owner {
            let pieces = chunks.get(&(cid.as_str(), s(attachment, "id")));
            if pieces.is_none_or(|ch| ch.indices.len() < n(attachment, "chunks") as usize) {
                m["delivery"] = json!("pending");
            } else if let Some(ch) = pieces {
                if ch.failed {
                    m["delivery"] = json!("failed");
                    if let Some(error) = &ch.error {
                        m["error"] = json!(error);
                    } else if let Some(obj) = m.as_object_mut() {
                        obj.remove("error");
                    }
                } else if ch.pending {
                    m["delivery"] = json!("pending");
                }
            }
        }
    }
    output.sort_by(|a, b| {
        (n(a, "timestamp"), s(a, "id"), n(a, "source")).cmp(&(
            n(b, "timestamp"),
            s(b, "id"),
            n(b, "source"),
        ))
    });
    let mut chats = inbox.conversations(data, &output, owner, include_deleted);
    inbox
        .invites
        .apply(&mut chats, &inbox.membership, prefs, owner, now);
    let groups: Vec<_> = inbox
        .membership
        .groups
        .into_iter()
        .map(|(_, g)| g)
        .collect();
    Ok(json!({"messages":output,"groups":groups,"conversations":chats,"authorized":authorized}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn holds_are_bound_to_a_single_undelivered_relay_recipient() {
        let peer = format!("04{}", "a".repeat(128));
        let owner = format!("04{}", "b".repeat(128));
        let prefix = "04aaaaaa…aaaaaa: ";
        let mut row = json!({"event":{"author":owner,"conversationId":peer,"recipients":[peer]},
            "local":true,"delivered":[],"missingPeerKey":true,"error":format!("{prefix}{NO_BINDING}")});
        assert!(held_for_keys(&row, &owner));
        assert!(!held_for_keys(&row, &peer));
        for (field, value) in [
            ("legacy", json!(true)),
            ("local", json!(false)),
            ("delivered", json!([peer])),
            ("missingPeerKey", json!(false)),
            ("error", json!("Timeout")),
            ("error", json!(NO_BINDING)),
        ] {
            let mut changed = row.clone();
            changed[field] = value;
            assert!(!held_for_keys(&changed, &owner));
        }
        for (field, value) in [
            ("author", json!(peer)),
            ("recipients", json!([peer, owner])),
            ("recipients", json!([owner])),
            ("route", json!("direct-only")),
            ("conversationId", json!("group:invalid")),
        ] {
            let mut changed = row.clone();
            changed["event"][field] = value;
            assert!(!held_for_keys(&changed, &owner));
        }
        row.as_object_mut().unwrap().remove("missingPeerKey");
        assert!(!held_for_keys(&row, &owner));
        row["error"] = json!(format!("{prefix}{OLD_NO_BINDING}"));
        assert!(held_for_keys(&row, &owner));
    }
}
