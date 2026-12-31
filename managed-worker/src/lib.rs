//! Managed-endpoint authorization policy. Inputs are internal results of the
//! ordinary authenticated client, never raw relay or MCP input. No crypto,
//! network, identity generation or unchecked conversion of wire events here.
use serde::{Deserialize, Serialize};

pub const MAX_GROUP_MEMBERS: usize = 8; // deliberately conservative stage cap
pub const MAX_AGE_MS: u64 = 7 * 24 * 60 * 60 * 1_000;
pub const MAX_FRESH_MS: u64 = 30_000;
pub const MAX_REPLY_BYTES: usize = 8_000; // conservative vs wire UTF-16 limit
pub const DISCLOSURE: &str = "Moshenic is Bowen’s managed assistant; messages are end-to-end encrypted and the owner may review DMs.";

#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Role { Agent, Owner }
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Action { Read, Reply, OwnerReview }
#[derive(Clone, Copy, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Kind { Direct, Group }

#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Conversation {
    pub id: String,
    pub kind: Kind,
    pub members: Vec<String>,
    pub owner_admin: bool,
    // Digest of the verified effective signed group/relationship state. Never
    // use the epoch from an incoming packet as proof of current membership.
    pub revision: String,
    pub accepted: bool,
    pub blocked: bool,
    pub archived: bool,
    pub muted: bool,
    pub mentions_only: bool,
    pub private_or_direct_only: bool,
    pub closed: bool,
    pub boundary_at: u64,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Grant {
    pub conversation: String,
    pub revision: String,
    pub approved_at: u64,
    // Set only after all ordinary per-recipient notice deliveries confirmed.
    pub notice_confirmed_at: Option<u64>,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Event {
    pub id: String,
    pub conversation: String, // canonical LOCAL conversation id
    pub revision: String,
    pub author: String,
    pub recipients: Vec<String>,
    pub received_at: u64,
    pub timestamp: u64,
    pub sequence: u64,
    // Must be derived only after v4 envelope verification, durable fingerprint
    // pin, ordinary v3 event validation and transport id/author/recipient match.
    pub verified: bool,
    pub ordinary_text: bool,
    pub mentioned_bot: bool,
    pub deleted_or_edited: bool,
    pub local_or_legacy: bool,
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Check {
    pub role: Role,
    pub action: Action,
    pub owner: String,
    pub bot: String,
    pub now: u64,
    pub complete_sync_at: u64,
    pub backlog: bool,
    pub grant: Grant,
    pub conversation: Conversation,
    pub event: Event,
    pub handled: bool,
}
#[derive(Clone, Debug, Serialize, PartialEq, Eq)]
pub struct ReplyRoute {
    pub conversation: String,
    pub reply_to: String,
    pub recipients: Vec<String>,
}

fn peer(s: &str) -> bool {
    s.len() == 130 && s.starts_with("04") && s.bytes().all(|c| c.is_ascii_digit() || (b'a'..=b'f').contains(&c))
}
fn uuid(s: &str) -> bool {
    s.len() == 36 && s.bytes().enumerate().all(|(i,c)| if [8,13,18,23].contains(&i) { c == b'-' } else { c.is_ascii_digit() || (b'a'..=b'f').contains(&c) })
}
fn same_set(a: &[String], b: &[String]) -> bool {
    a.len() == b.len() && a.iter().all(|x| b.contains(x)) && b.iter().all(|x| a.contains(x))
}

pub fn authorize(i: &Check) -> Option<ReplyRoute> {
    let c = &i.conversation;
    let e = &i.event;
    let g = &i.grant;
    let ready = g.notice_confirmed_at?;
    if !peer(&i.owner) || !peer(&i.bot) || i.owner == i.bot || !peer(&e.author) || e.author == i.bot
        || !uuid(&e.id) || !e.verified || !e.ordinary_text || e.deleted_or_edited || e.local_or_legacy
        || i.backlog || i.complete_sync_at == 0 || i.complete_sync_at > i.now || i.now - i.complete_sync_at > MAX_FRESH_MS
        || !c.accepted || c.blocked || c.archived || c.muted || c.private_or_direct_only || c.closed
        || (c.mentions_only && !e.mentioned_bot) || c.id != e.conversation || c.id != g.conversation
        || c.revision.is_empty() || c.revision.len() > 256 || c.revision != g.revision || c.revision != e.revision
        || g.approved_at == 0 || ready < g.approved_at || ready >= e.received_at || ready >= e.timestamp
        || e.timestamp <= c.boundary_at || e.received_at > i.now || e.timestamp > i.now
        || i.now - e.received_at > MAX_AGE_MS || i.now - e.timestamp > MAX_AGE_MS || e.sequence == 0
        || (i.action != Action::OwnerReview && i.handled)
        || !matches!((i.role, i.action), (Role::Agent, Action::Read | Action::Reply) | (Role::Owner, Action::OwnerReview)) {
        return None;
    }
    if !c.members.contains(&i.bot) || !c.members.contains(&e.author) || c.members.iter().any(|p| !peer(p))
        || c.members.len() > MAX_GROUP_MEMBERS || c.members.iter().enumerate().any(|(n,p)| c.members[..n].contains(p)) {
        return None;
    }
    match c.kind {
        Kind::Direct => {
            if c.id != e.author || c.members.len() != 2 || e.recipients != [i.bot.clone()] { return None; }
        }
        Kind::Group => {
            if i.action == Action::OwnerReview || !c.owner_admin || !c.members.contains(&i.owner)
                || !c.id.strip_prefix("group:").is_some_and(uuid) { return None; }
            let expected: Vec<_> = c.members.iter().filter(|p| *p != &e.author).cloned().collect();
            if !same_set(&e.recipients, &expected) { return None; }
        }
    }
    // Do not accept destination input from an MCP caller. Returned route only
    // applies to this validated source event, under this current revision.
    Some(ReplyRoute { conversation: c.id.clone(), reply_to: e.id.clone(),
        recipients: c.members.iter().filter(|p| *p != &i.bot).cloned().collect() })
}

pub fn valid_reply(text: &str) -> bool {
    !text.trim().is_empty() && text.len() <= MAX_REPLY_BYTES
}

#[cfg(feature = "wasm")]
#[wasm_bindgen::prelude::wasm_bindgen]
pub fn authorize_json(input: &str) -> String {
    if input.len() > 32_768 { return "null".into(); }
    serde_json::from_str::<Check>(input).ok().and_then(|i| authorize(&i))
        .and_then(|r| serde_json::to_string(&r).ok()).unwrap_or_else(|| "null".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn addr(c: char) -> String { format!("04{}", c.to_string().repeat(128)) }
    fn direct() -> Check {
        let (owner,bot,other)=(addr('a'),addr('b'),addr('c'));
        Check { role: Role::Agent, action: Action::Reply, owner, bot: bot.clone(), now: 1000,
            complete_sync_at: 999, backlog: false, handled: false,
            conversation: Conversation { id: other.clone(), kind: Kind::Direct, members: vec![bot.clone(),other.clone()], owner_admin: false,
                revision:"r1".into(), accepted:true, blocked:false, archived:false, muted:false, mentions_only:false,
                private_or_direct_only:false, closed:false, boundary_at:0 },
            grant: Grant { conversation:other.clone(), revision:"r1".into(), approved_at:1, notice_confirmed_at:Some(10) },
            event: Event { id:"7eadb399-d7bc-4877-9cd9-c684e8463d8b".into(), conversation:other.clone(), revision:"r1".into(),
                author:other, recipients:vec![bot], received_at:30, timestamp:29, sequence:1, verified:true,
                ordinary_text:true, mentioned_bot:false, deleted_or_edited:false, local_or_legacy:false } }
    }
    #[test] fn direct_same_conversation() {
        let i=direct(); let r=authorize(&i).unwrap();
        assert_eq!(r.conversation,i.event.author); assert_eq!(r.reply_to,i.event.id); assert_eq!(r.recipients,vec![i.event.author]);
    }
    #[test] fn gates() {
        for mutate in [
            (|i: &mut Check| i.backlog=true) as fn(&mut Check),
            |i| i.event.verified=false, |i| i.event.ordinary_text=false, |i| i.handled=true,
            |i| i.grant.notice_confirmed_at=None, |i| i.conversation.private_or_direct_only=true,
            |i| i.conversation.boundary_at=29, |i| i.conversation.revision="changed".into(),
            |i| i.event.recipients=vec![i.owner.clone()], |i| i.role=Role::Owner,
            |i| i.conversation.muted=true, |i| i.complete_sync_at=0, |i| i.event.deleted_or_edited=true,
        ] { let mut i=direct(); mutate(&mut i); assert!(authorize(&i).is_none()); }
    }
    #[test] fn group_owner_review_is_forbidden_and_membership_is_current() {
        let mut i=direct(); let group="group:7eadb399-d7bc-4877-9cd9-c684e8463d8b".to_string();
        i.conversation.id=group.clone(); i.event.conversation=group.clone(); i.grant.conversation=group;
        i.conversation.kind=Kind::Group; i.conversation.owner_admin=true;
        i.conversation.members.push(i.owner.clone()); i.event.recipients.push(i.owner.clone());
        assert!(authorize(&i).is_some());
        i.action=Action::OwnerReview; i.role=Role::Owner; assert!(authorize(&i).is_none());
        i.role=Role::Agent; i.action=Action::Reply; i.conversation.members.retain(|x| x != &i.owner); assert!(authorize(&i).is_none());
    }
}
