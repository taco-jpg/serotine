//! Signed group/community membership, monotonic room authority and atomic admission.
use crate::{
    Context, Error, Result,
    calls::{self, number, strv},
    protocol::{self, RequestProof},
    storage::{Query, execute, first, rows},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
pub const LIMIT: i64 = 8;
pub const LEASE_MS: i64 = 30_000;

const ALLOWED: &str = "EXISTS(SELECT 1 FROM CallRoomAuthority a WHERE a.scopeId = m.scopeId AND EXISTS(SELECT 1 FROM json_each(a.stateJson, '$.members') WHERE value = m.publicKey) AND COALESCE(json_extract(a.stateJson, '$.deleted'), 0) = 0 AND NOT EXISTS(SELECT 1 FROM json_each(a.stateJson, '$.bans') WHERE value = m.publicKey) AND (a.kind = 'group' OR EXISTS(SELECT 1 FROM json_each(a.stateJson, '$.channels') c WHERE json_extract(c.value, '$.id') = m.channelId AND json_extract(c.value, '$.kind') = 'voice' AND (json_extract(c.value, '$.posting') = 'members' OR json_extract(a.stateJson, '$.owner') = m.publicKey OR EXISTS(SELECT 1 FROM json_each(a.stateJson, '$.coOwners') WHERE value = m.publicKey) OR EXISTS(SELECT 1 FROM json_each(a.stateJson, '$.moderators') WHERE value = m.publicKey))))) AND NOT EXISTS(SELECT 1 FROM RetiredIdentity WHERE publicKey = m.publicKey)";
fn invalid() -> Error {
    Error::bad("Invalid room calling request. Reload Serotine and retry.")
}
fn shape(value: &Value, fields: &[&str]) -> Result<()> {
    if protocol::exact(value, fields, &[]) {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn contains(value: &Value, target: &Value) -> bool {
    value.as_array().is_some_and(|v| v.contains(target))
}
fn text(value: &Value, max: usize, empty: bool) -> bool {
    value
        .as_str()
        .is_some_and(|v| v.encode_utf16().count() <= max && (empty || !v.trim().is_empty()))
}
fn positive(value: &Value) -> bool {
    protocol::integer(value).is_some_and(|n| n > 0)
}
fn unique_keys(value: &Value, max: usize) -> bool {
    let Some(keys) = value.as_array() else {
        return false;
    };
    keys.len() <= max
        && keys.iter().all(|v| protocol::public_key(strv(v)))
        && keys.iter().map(strv).collect::<HashSet<_>>().len() == keys.len()
}
pub fn community_owner(id: &str) -> Option<&str> {
    let body = id.strip_prefix("community:")?;
    let (owner, key) = body.split_once(':')?;
    (protocol::public_key(owner) && protocol::id(key)).then_some(owner)
}
pub fn valid_room_id(value: &str) -> bool {
    if let Some((group, admin)) = value.split_once(":admin:") {
        return group.strip_prefix("group:").is_some_and(protocol::id)
            && protocol::public_key(admin);
    }
    if let Some((community, channel)) = value.split_once(":channel:") {
        return community_owner(community).is_some() && protocol::id(channel);
    }
    false
}
pub fn room_id(target: &Value) -> String {
    if target["kind"] == "group" {
        format!(
            "{}:admin:{}",
            strv(&target["group"]["id"]),
            strv(&target["group"]["admin"])
        )
    } else {
        format!(
            "{}:channel:{}",
            strv(&target["community"]["id"]),
            strv(&target["channelId"])
        )
    }
}
fn channel_fields(channel: &Value) -> Value {
    let mut fields = vec![
        channel["id"].clone(),
        channel["name"].clone(),
        channel["posting"].clone(),
    ];
    if let Some(kind) = channel.get("kind") {
        fields.push(kind.clone());
    }
    json!(fields)
}
fn state_fields(s: &Value) -> Vec<Value> {
    let mut fields = [
        "id",
        "owner",
        "name",
        "description",
        "epoch",
        "updatedAt",
        "members",
        "moderators",
        "bans",
    ]
    .iter()
    .map(|k| s[*k].clone())
    .collect::<Vec<_>>();
    fields.push(json!(
        s["channels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(channel_fields)
            .collect::<Vec<_>>()
    ));
    fields.extend([
        s["admission"].clone(),
        s["joiningPaused"].clone(),
        s["inviteGeneration"].clone(),
    ]);
    fields
}
fn state_text(s: &Value) -> String {
    let modern = s["version"] == 2;
    let mut fields = vec![json!(if modern {
        "serotine:community-state:v2"
    } else {
        "serotine:community-state:v1"
    })];
    fields.extend(state_fields(s));
    if modern {
        fields.extend([
            s["coOwners"].clone(),
            s["transfers"].clone(),
            s["signer"].clone(),
            s["deleted"].clone(),
        ]);
    }
    protocol::js_json(&json!(fields))
}
fn handoff_hash(s: &Value) -> String {
    let mut fields = vec![json!("serotine:community-handoff:v2")];
    fields.extend(state_fields(s));
    fields.extend([
        s["coOwners"].clone(),
        s["signer"].clone(),
        s["deleted"].clone(),
    ]);
    hex::encode(Sha256::digest(protocol::js_json(&json!(fields)).as_bytes()))
}

pub fn valid_community_state(s: &Value, now: i64) -> bool {
    let basic = [
        "id",
        "owner",
        "name",
        "description",
        "epoch",
        "updatedAt",
        "members",
        "moderators",
        "bans",
        "channels",
        "admission",
        "joiningPaused",
        "inviteGeneration",
        "signature",
    ];
    let modern = s["version"] == 2;
    let extra: &[&str] = if modern {
        &["version", "coOwners", "transfers", "signer", "deleted"]
    } else {
        &[]
    };
    if !protocol::exact(s, &basic, extra)
        || community_owner(strv(&s["id"])).is_none()
        || !protocol::public_key(strv(&s["owner"]))
        || !text(&s["name"], 80, false)
        || !text(&s["description"], 500, true)
        || !positive(&s["epoch"])
        || !positive(&s["updatedAt"])
        || number(&s["updatedAt"]) > now + 60_000
        || !positive(&s["inviteGeneration"])
        || !unique_keys(&s["members"], 20)
        || !contains(&s["members"], &s["owner"])
        || !unique_keys(&s["moderators"], 20)
        || !unique_keys(&s["bans"], 100)
        || !matches!(strv(&s["admission"]), "direct" | "approval")
        || !s["joiningPaused"].is_boolean()
    {
        return false;
    }
    if s["moderators"]
        .as_array()
        .unwrap()
        .iter()
        .any(|v| *v == s["owner"] || !contains(&s["members"], v))
        || s["bans"]
            .as_array()
            .unwrap()
            .iter()
            .any(|v| contains(&s["members"], v))
    {
        return false;
    }
    let Some(channels) = s["channels"].as_array() else {
        return false;
    };
    if channels.is_empty() || channels.len() > 8 {
        return false;
    }
    let mut ids = HashSet::new();
    let mut names = HashSet::new();
    for c in channels {
        if !protocol::exact(c, &["id", "name", "posting"], &["kind"])
            || !protocol::id(strv(&c["id"]))
            || !text(&c["name"], 40, false)
            || !matches!(strv(&c["posting"]), "members" | "moderators")
            || c.get("kind").is_some_and(|v| v != "text" && v != "voice")
            || !ids.insert(strv(&c["id"]))
            || !names.insert(strv(&c["name"]).trim().to_lowercase())
        {
            return false;
        }
    }
    if !modern {
        return community_owner(strv(&s["id"])) == Some(strv(&s["owner"]))
            && protocol::verify_signature(
                &state_text(s),
                strv(&s["signature"]),
                strv(&s["owner"]),
            );
    }
    if !unique_keys(&s["coOwners"], 20)
        || s["coOwners"].as_array().unwrap().iter().any(|v| {
            *v == s["owner"] || !contains(&s["members"], v) || contains(&s["moderators"], v)
        })
        || !s["deleted"].is_boolean()
        || !protocol::public_key(strv(&s["signer"]))
        || !protocol::valid_community_transfers(strv(&s["id"]), &s["transfers"])
        || s["deleted"] == true
            && (s["joiningPaused"] != true
                || !s["coOwners"].as_array().unwrap().is_empty()
                || !s["moderators"].as_array().unwrap().is_empty())
    {
        return false;
    }
    let last = s["transfers"].as_array().and_then(|v| v.last());
    let owner = last
        .map(|t| strv(&t["to"]))
        .or_else(|| community_owner(strv(&s["id"])));
    if owner != Some(strv(&s["owner"]))
        || last.is_some_and(|t| number(&s["epoch"]) < number(&t["epoch"]))
    {
        return false;
    }
    if s["signer"] != s["owner"]
        && last.is_none_or(|t| {
            s["signer"] != t["from"]
                || s["epoch"] != t["epoch"]
                || s["deleted"] == true
                || strv(&t["stateHash"]) != handoff_hash(s)
        })
    {
        return false;
    }
    protocol::verify_signature(&state_text(s), strv(&s["signature"]), strv(&s["signer"]))
}

pub fn valid_group_state(g: &Value, now: i64) -> bool {
    if !g.is_object()
        || !strv(&g["id"])
            .strip_prefix("group:")
            .is_some_and(protocol::id)
        || !text(&g["name"], 80, false)
        || !protocol::public_key(strv(&g["admin"]))
        || !unique_keys(&g["members"], 20)
        || !contains(&g["members"], &g["admin"])
        || !positive(&g["epoch"])
        || !positive(&g["updatedAt"])
        || number(&g["updatedAt"]) > now + 60_000
    {
        return false;
    }
    let modern = g["protocol"] == 2;
    if g.get("protocol").is_some() && !modern {
        return false;
    }
    if modern {
        let Some(admissions) = g["admissions"].as_array() else {
            return false;
        };
        let Some(legacy) = g["legacyMembers"].as_array() else {
            return false;
        };
        let Some(consumed) = g["consumedInvitations"].as_array() else {
            return false;
        };
        if admissions.len() > 20
            || !legacy.is_empty()
            || consumed.len() > 512
            || consumed.iter().any(|v| !protocol::id(strv(v)))
            || g.get("deleted").is_some_and(|v| !v.is_boolean())
        {
            return false;
        }
        let mut invitees = HashSet::new();
        for a in admissions {
            if !protocol::valid_group_acceptance(a, now)
                || a["invitation"]["groupId"] != g["id"]
                || a["invitation"]["admin"] != g["admin"]
                || !consumed.contains(&a["invitation"]["id"])
                || !invitees.insert(strv(&a["invitation"]["invitee"]))
            {
                return false;
            }
        }
        if g["members"]
            .as_array()
            .unwrap()
            .iter()
            .any(|m| *m != g["admin"] && !invitees.contains(strv(m)))
        {
            return false;
        }
    } else if [
        "admissions",
        "legacyMembers",
        "consumedInvitations",
        "deleted",
    ]
    .iter()
    .any(|k| g.get(*k).is_some())
    {
        return false;
    }
    let mut fields = vec![json!(if modern {
        "serotine:group:v4"
    } else {
        "serotine:group:v3"
    })];
    fields.extend(
        ["id", "name", "admin", "members", "epoch", "updatedAt"]
            .iter()
            .map(|k| g[*k].clone()),
    );
    if modern {
        fields.extend([
            g["admissions"].clone(),
            g["legacyMembers"].clone(),
            g["consumedInvitations"].clone(),
            g.get("deleted").cloned().unwrap_or(json!(false)),
        ]);
    }
    protocol::verify_signature(
        &protocol::js_json(&json!(fields)),
        strv(&g["signature"]),
        strv(&g["admin"]),
    )
}

pub fn can_join_voice(s: &Value, address: &str, channel: &str) -> bool {
    let Some(c) = s["channels"]
        .as_array()
        .and_then(|v| v.iter().find(|c| strv(&c["id"]) == channel))
    else {
        return false;
    };
    let who = json!(address);
    c["kind"] == "voice"
        && s["deleted"] != true
        && contains(&s["members"], &who)
        && !contains(&s["bans"], &who)
        && (c["posting"] == "members"
            || s["owner"] == who
            || contains(&s["coOwners"], &who)
            || contains(&s["moderators"], &who))
}

fn authority_checkpoint(state: &Value) -> Value {
    if state.get("admin").is_some() {
        json!({"epoch":state["epoch"],"admin":state["admin"],"deleted":state["deleted"]==true})
    } else {
        let mut v =
            json!({"epoch":state["epoch"],"owner":state["owner"],"deleted":state["deleted"]==true});
        if let Some(version) = state.get("version") {
            v["version"] = version.clone();
        }
        if let Some(transfers) = state["transfers"].as_array() {
            v["transfers"] = json!(
                transfers
                    .iter()
                    .map(|t| json!({"signature":t["signature"]}))
                    .collect::<Vec<_>>()
            );
        }
        v
    }
}
fn authorization_state(state: &Value) -> String {
    let v = if state.get("admin").is_some() {
        json!({"members":state["members"],"deleted":state["deleted"]==true})
    } else {
        let channels: Vec<_> = state["channels"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|c| {
                let mut v = json!({"id":c["id"],"posting":c["posting"]});
                if let Some(kind) = c.get("kind") {
                    v["kind"] = kind.clone();
                }
                v
            })
            .collect();
        let mut v = json!({"members":state["members"],"owner":state["owner"],"deleted":state["deleted"]==true,"moderators":state["moderators"],"channels":channels});
        if let Some(coowners) = state.get("coOwners") {
            v["coOwners"] = coowners.clone();
        }
        v
    };
    protocol::js_json(&v)
}
pub async fn cleanup(ctx: &Context<'_>) -> Result<()> {
    execute(ctx.db, &format!("DELETE FROM CallRoomMember WHERE publicKey IN (SELECT m.publicKey FROM CallRoomMember m WHERE m.expiresAt <= ? OR NOT ({ALLOWED}) LIMIT 256)"), vec![json!(ctx.now)]).await?;
    execute(ctx.db, &format!("DELETE FROM CallRoomSignal WHERE sequence IN (SELECT s.sequence FROM CallRoomSignal s WHERE s.expiresAt <= ? OR NOT EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = s.sender AND m.sessionId = s.senderSession AND m.roomId = s.roomId AND m.expiresAt > ? AND {ALLOWED}) OR NOT EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = s.recipient AND m.sessionId = s.targetSession AND m.roomId = s.roomId AND m.expiresAt > ? AND {ALLOWED}) LIMIT 512)"), vec![json!(ctx.now),json!(ctx.now),json!(ctx.now)]).await?;
    execute(ctx.db, "UPDATE CallRoomAuthority SET stateJson = NULL WHERE stateJson IS NOT NULL AND scopeId IN (SELECT a.scopeId FROM CallRoomAuthority a WHERE a.stateJson IS NOT NULL AND NOT EXISTS(SELECT 1 FROM CallRoomMember WHERE scopeId = a.scopeId AND expiresAt > ?) LIMIT 128)", vec![json!(ctx.now)]).await?;
    Ok(())
}
fn advances(next: &Value, prior: &Value, kind: &str) -> bool {
    if prior["deleted"] == true {
        return false;
    }
    if kind == "group" {
        return next["admin"] == prior["admin"] && number(&next["epoch"]) > number(&prior["epoch"]);
    }
    if prior["version"] == 2 && next["version"] != 2 {
        return false;
    }
    let old = prior["transfers"].as_array();
    let new = next["transfers"].as_array();
    if old.into_iter().flatten().enumerate().any(|(i, t)| {
        new.and_then(|a| a.get(i))
            .is_none_or(|n| t["signature"] != n["signature"])
    }) {
        return false;
    }
    new.map_or(0, Vec::len) > old.map_or(0, Vec::len)
        || next["version"] == 2 && prior["version"] != 2
        || number(&next["epoch"]) > number(&prior["epoch"])
}
/// A dissolved modern group cannot re-enter a room with an older signed roster.
/// The durable group marker is authoritative; cleanup is repeatable after errors.
async fn require_open_group(ctx: &Context<'_>, room: &str) -> Result<()> {
    let Some((group, admin)) = room.split_once(":admin:") else {
        return Ok(());
    };
    if !group.starts_with("group:") {
        return Ok(());
    }
    let terminal = first(
        ctx.db,
        "SELECT terminalAt FROM GroupAuthority WHERE groupId = ? AND admin = ? AND terminalAt > 0",
        vec![json!(group), json!(admin)],
    )
    .await?;
    if terminal.is_none() {
        return Ok(());
    }
    ctx.db.batch(vec![
        Query::new("DELETE FROM CallRoomMember WHERE scopeId = ?", vec![json!(room)]),
        Query::new("DELETE FROM CallRoomSignal WHERE roomId = ?", vec![json!(room)]),
        Query::new("UPDATE CallRoomAuthority SET checkpointJson = json_set(checkpointJson, '$.deleted', json('true')), stateJson = NULL WHERE scopeId = ?", vec![json!(room)]),
    ]).await?;
    Err(Error::new(403, "This group has been dissolved."))
}
async fn checkpoint<'a>(
    ctx: &Context<'_>,
    target: &'a Value,
    me: &str,
    publishing_only: bool,
) -> Result<(String, &'a Value)> {
    let (scope, state) = match strv(&target["kind"]) {
        "group" => {
            shape(target, &["kind", "group"])?;
            let g = &target["group"];
            if !protocol::exact(
                g,
                &[
                    "id",
                    "name",
                    "admin",
                    "members",
                    "epoch",
                    "updatedAt",
                    "signature",
                ],
                &[
                    "protocol",
                    "admissions",
                    "legacyMembers",
                    "consumedInvitations",
                    "deleted",
                ],
            ) || !valid_group_state(g, ctx.now)
            {
                return Err(Error::new(
                    403,
                    "The group membership proof could not be verified.",
                ));
            }
            (room_id(target), g)
        }
        "channel" => {
            shape(target, &["kind", "community", "channelId"])?;
            if !protocol::id(strv(&target["channelId"]))
                || !valid_community_state(&target["community"], ctx.now)
            {
                return Err(Error::new(
                    403,
                    "The community membership proof could not be verified.",
                ));
            }
            (
                strv(&target["community"]["id"]).to_owned(),
                &target["community"],
            )
        }
        _ => return Err(invalid()),
    };
    if target["kind"] == "group" {
        require_open_group(ctx, &scope).await?;
    }
    let publisher = publishing_only
        && state.get("owner").is_some()
        && (strv(&state["owner"]) == me || strv(&state["signer"]) == me);
    if (!contains(&state["members"], &json!(me)) || contains(&state["bans"], &json!(me)))
        && !publisher
    {
        return Err(Error::new(
            403,
            "You are no longer a member of this conversation.",
        ));
    }
    for _ in 0..4 {
        let prior = first(ctx.db, "SELECT scopeId, kind, signature, checkpointJson, stateJson FROM CallRoomAuthority WHERE scopeId = ?", vec![json!(scope)]).await?;
        if let Some(prior) = prior {
            if prior["signature"] == state["signature"] { return Ok((scope, state)); }
            let saved: Value = serde_json::from_str(strv(&prior["checkpointJson"])).map_err(|_| Error::unavailable("Room authority is unavailable."))?;
            if prior["kind"] != target["kind"] || !advances(state, &saved, strv(&target["kind"])) { return Err(Error::new(409,"This membership proof is out of date. Wait for the conversation to sync and retry.")); }
            if execute(ctx.db, "UPDATE CallRoomAuthority SET signature = ?, checkpointJson = ?, stateJson = ? WHERE scopeId = ? AND signature = ?",
                vec![state["signature"].clone(),json!(protocol::js_json(&authority_checkpoint(state))),json!(authorization_state(state)),json!(scope),prior["signature"].clone()]).await? == 1 { return Ok((scope,state)); }
        } else if execute(ctx.db, "INSERT OR IGNORE INTO CallRoomAuthority(scopeId, kind, signature, checkpointJson, stateJson) VALUES (?, ?, ?, ?, ?)",
            vec![json!(scope),target["kind"].clone(),state["signature"].clone(),json!(protocol::js_json(&authority_checkpoint(state))),json!(authorization_state(state))]).await? == 1 { return Ok((scope,state)); }
    }
    Err(Error::new(
        409,
        "The conversation membership changed. Retry joining the call.",
    ))
}
async fn snapshot(ctx: &Context<'_>, room: &str) -> Result<Value> {
    let participants = rows(ctx.db, &format!("SELECT m.publicKey, m.sessionId, m.mode, m.policy, m.joinedAt, m.expiresAt FROM CallRoomMember m WHERE m.roomId = ? AND m.expiresAt > ? AND {ALLOWED} ORDER BY m.joinedAt, m.publicKey LIMIT ?"), vec![json!(room),json!(ctx.now),json!(LIMIT)]).await?;
    Ok(json!({"roomId":room,"participants":participants,"limit":LIMIT}))
}
fn notify(room: &Value) -> Value {
    json!(
        room["participants"]
            .as_array()
            .into_iter()
            .flatten()
            .map(|p| p["publicKey"].clone())
            .collect::<Vec<_>>()
    )
}
pub fn encrypted_signal(s: &Value) -> bool {
    s.is_object()
        && protocol::id(strv(&s["id"]))
        && valid_room_id(strv(&s["roomId"]))
        && protocol::public_key(strv(&s["sender"]))
        && protocol::public_key(strv(&s["recipient"]))
        && s["sender"] != s["recipient"]
        && protocol::id(strv(&s["senderSession"]))
        && protocol::id(strv(&s["targetSession"]))
        && protocol::integer(&s["expiresAt"]).is_some()
        && s["encryptedData"]
            .as_str()
            .is_some_and(|v| (32..=calls::PACKET_LIMIT).contains(&v.encode_utf16().count()))
}

pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    if !data.is_object()
        || !matches!(
            action,
            "room:join" | "room:status" | "room:poll" | "room:send" | "room:leave"
        )
        || !protocol::id(strv(&data["sessionId"]))
    {
        return Err(invalid());
    }
    calls::authorize(ctx, action, data, proof).await?;
    let me = proof.public_key.as_str();
    let device = strv(&data["sessionId"]);
    let now = ctx.now;
    cleanup(ctx).await?;
    if action == "room:leave" {
        shape(data, &["sessionId", "roomId"])?;
        if !valid_room_id(strv(&data["roomId"])) {
            return Err(invalid());
        }
        let removed = execute(
            ctx.db,
            "DELETE FROM CallRoomMember WHERE publicKey = ? AND sessionId = ? AND roomId = ?",
            vec![json!(me), json!(device), data["roomId"].clone()],
        )
        .await?;
        cleanup(ctx).await?;
        let mut recipients = vec![];
        if removed == 1 {
            recipients.push(json!(me));
            let room = snapshot(ctx, strv(&data["roomId"])).await?;
            recipients.extend(notify(&room).as_array().unwrap().clone());
        }
        return Ok(json!({"success":true,"_notify":recipients}));
    }
    if action == "room:send" {
        shape(data, &["sessionId", "signal"])?;
        let s = &data["signal"];
        if !encrypted_signal(s)
            || strv(&s["sender"]) != me
            || strv(&s["senderSession"]) != device
            || number(&s["expiresAt"]) <= now
            || number(&s["expiresAt"]) > now + calls::SIGNAL_TTL_MS + calls::CLOCK_SKEW_MS
        {
            return Err(invalid());
        }
        crate::v5::check_call_signal(ctx, s).await?;
        require_open_group(ctx, strv(&s["roomId"])).await?;
        let inserted = execute(ctx.db,&format!("INSERT INTO CallRoomSignal(id, roomId, sender, recipient, senderSession, targetSession, expiresAt, encryptedData) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = ? AND m.sessionId = ? AND m.roomId = ? AND m.expiresAt > ? AND {ALLOWED}) AND EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = ? AND m.sessionId = ? AND m.roomId = ? AND m.expiresAt > ? AND {ALLOWED}) AND (SELECT COUNT(*) FROM CallRoomSignal WHERE roomId = ? AND expiresAt > ?) < 2048 ON CONFLICT(id) DO NOTHING"),
            vec![s["id"].clone(),s["roomId"].clone(),s["sender"].clone(),s["recipient"].clone(),s["senderSession"].clone(),s["targetSession"].clone(),s["expiresAt"].clone(),s["encryptedData"].clone(),json!(me),json!(device),s["roomId"].clone(),json!(now),s["recipient"].clone(),s["targetSession"].clone(),s["roomId"].clone(),json!(now),s["roomId"].clone(),json!(now)]).await?;
        if inserted != 1 {
            return Err(Error::new(
                409,
                "This room signal is stale, already used, or belongs to another device or membership.",
            ));
        }
        return Ok(json!({"success":true,"_notify":[me,s["recipient"]]}));
    }
    shape(
        data,
        match action {
            "room:join" => &["sessionId", "target", "mode", "policy"],
            "room:poll" => &["sessionId", "target", "after"],
            _ => &["sessionId", "target"],
        },
    )?;
    if action == "room:join" {
        if !matches!(strv(&data["mode"]), "voice" | "video")
            || !matches!(strv(&data["policy"]), "all" | "relay")
        {
            return Err(invalid());
        }
        if data["policy"] != "all" {
            return Err(Error::new(409,"Calling now chooses direct or managed TURN routes automatically. Reload Serotine to update calling.").with_code("direct-only"));
        }
    }
    if action == "room:poll" && !protocol::integer(&data["after"]).is_some_and(|n| n >= 0) {
        return Err(invalid());
    }
    let target = &data["target"];
    let (scope, state) = checkpoint(ctx, target, me, action == "room:status").await?;
    let room_id = room_id(target);
    cleanup(ctx).await?;
    let channel = target["kind"] == "channel";
    if action == "room:join" && channel && data["mode"] != "voice" {
        return Err(Error::bad(
            "Voice channels support microphone audio. Start a group video call to use a camera.",
        ));
    }
    let accessible = state["deleted"] != true
        && (!channel || can_join_voice(state, me, strv(&target["channelId"])));
    if action == "room:status" {
        let room = if accessible {
            snapshot(ctx, &room_id).await?
        } else {
            json!({"roomId":room_id,"participants":[],"limit":LIMIT})
        };
        return Ok(json!({"success":true,"room":room}));
    }
    if !accessible {
        return Err(Error::new(
            403,
            if channel {
                "This voice channel is no longer available to you."
            } else {
                "This group has been dissolved."
            },
        ));
    }
    if action == "room:join" {
        let hydrate = Query::new(
            "UPDATE CallRoomAuthority SET stateJson = ? WHERE scopeId = ? AND signature = ?",
            vec![
                json!(authorization_state(state)),
                json!(scope),
                state["signature"].clone(),
            ],
        );
        let admission = Query::new(
            "INSERT INTO CallRoomMember(publicKey, roomId, scopeId, channelId, sessionId, mode, policy, joinedAt, expiresAt) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM CallRoomAuthority WHERE scopeId = ? AND signature = ? AND stateJson IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM RetiredIdentity WHERE publicKey = ?) AND NOT EXISTS(SELECT 1 FROM CallSession WHERE (caller = ? OR recipient = ?) AND status != 'ended' AND expiresAt > ?) AND NOT EXISTS(SELECT 1 FROM CallRoomMember WHERE publicKey = ? AND expiresAt > ? AND (roomId != ? OR sessionId != ?)) AND NOT EXISTS(SELECT 1 FROM CallRoomMember WHERE roomId = ? AND expiresAt > ? AND policy != ?) AND ((SELECT COUNT(*) FROM CallRoomMember WHERE roomId = ? AND expiresAt > ?) < ? OR EXISTS(SELECT 1 FROM CallRoomMember WHERE publicKey = ? AND roomId = ? AND sessionId = ? AND expiresAt > ?)) ON CONFLICT(publicKey) DO UPDATE SET roomId = excluded.roomId, scopeId = excluded.scopeId, channelId = excluded.channelId, sessionId = excluded.sessionId, mode = excluded.mode, policy = excluded.policy, joinedAt = CASE WHEN CallRoomMember.sessionId = excluded.sessionId THEN CallRoomMember.joinedAt ELSE excluded.joinedAt END, expiresAt = excluded.expiresAt",
            vec![
                json!(me),
                json!(room_id),
                json!(scope),
                if channel {
                    target["channelId"].clone()
                } else {
                    Value::Null
                },
                json!(device),
                data["mode"].clone(),
                data["policy"].clone(),
                json!(now),
                json!(now + LEASE_MS),
                json!(scope),
                state["signature"].clone(),
                json!(me),
                json!(me),
                json!(me),
                json!(now),
                json!(me),
                json!(now),
                json!(room_id),
                json!(device),
                json!(room_id),
                json!(now),
                data["policy"].clone(),
                json!(room_id),
                json!(now),
                json!(LIMIT),
                json!(me),
                json!(room_id),
                json!(device),
                json!(now),
            ],
        );
        let writes = ctx.db.batch(vec![hydrate, admission]).await?;
        if writes.get(1).is_none_or(|r| r.changes != 1) {
            cleanup(ctx).await?;
            return Err(Error::new(
                409,
                "The room is full, your identity is already in a call, or its connection setting differs. Calls allow up to 8 people using the same connection setting.",
            ));
        }
        let room = snapshot(ctx, &room_id).await?;
        return Ok(json!({"success":true,"_notify":notify(&room),"room":room}));
    }
    let touched=execute(ctx.db,"UPDATE CallRoomMember SET expiresAt = ? WHERE publicKey = ? AND sessionId = ? AND roomId = ? AND expiresAt > ? AND EXISTS(SELECT 1 FROM CallRoomAuthority WHERE scopeId = ? AND signature = ?)",vec![json!(now+LEASE_MS),json!(me),json!(device),json!(room_id),json!(now),json!(scope),state["signature"].clone()]).await?;
    if touched != 1 {
        return Err(Error::new(
            409,
            "Your room session expired or is active on another device. Join the call again.",
        ));
    }
    let signals=rows(ctx.db,&format!("SELECT s.* FROM CallRoomSignal s WHERE s.roomId = ? AND s.recipient = ? AND s.targetSession = ? AND s.sequence > ? AND s.expiresAt > ? AND EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = s.sender AND m.sessionId = s.senderSession AND m.roomId = s.roomId AND m.expiresAt > ? AND {ALLOWED}) AND EXISTS(SELECT 1 FROM CallRoomMember m WHERE m.publicKey = s.recipient AND m.sessionId = s.targetSession AND m.roomId = s.roomId AND m.expiresAt > ? AND {ALLOWED}) ORDER BY s.sequence LIMIT ?"),vec![json!(room_id),json!(me),json!(device),data["after"].clone(),json!(now),json!(now),json!(now),json!(calls::PAGE_SIZE)]).await?;
    let cursor = signals
        .last()
        .map(|s| s["sequence"].clone())
        .unwrap_or_else(|| data["after"].clone());
    Ok(
        json!({"success":true,"room":snapshot(ctx,&room_id).await?,"signals":signals,"nextCursor":cursor}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn room_authority_is_bound_to_its_founder() {
        let key = format!("04{}", "ab".repeat(64));
        let id = "b630d7a5-4b80-4a90-8299-83e90d0226ae";
        assert!(valid_room_id(&format!("group:{id}:admin:{key}")));
        assert!(!valid_room_id(&format!("group:{id}")));
        assert!(valid_room_id(&format!("community:{key}:{id}:channel:{id}")));
        assert!(!valid_room_id(&format!(
            "community:{key}:{id}:channel:{id}:extra"
        )));
    }
    #[test]
    fn deleted_authority_and_transfer_history_cannot_regress() {
        assert!(!advances(
            &json!({"epoch":3,"admin":"a"}),
            &json!({"epoch":2,"admin":"a","deleted":true}),
            "group"
        ));
        assert!(!advances(
            &json!({"epoch":3,"version":2,"transfers":[]}),
            &json!({"epoch":2,"version":2,"transfers":[{"signature":"one"}]}),
            "channel"
        ));
        assert!(advances(
            &json!({"epoch":1,"version":2,"transfers":[{"signature":"one"}]}),
            &json!({"epoch":8,"version":2,"transfers":[]}),
            "channel"
        ));
    }
    #[test]
    fn moderator_voice_permissions_require_membership() {
        let s = json!({"owner":"owner","members":["owner","moderator","member"],"moderators":["moderator"],"bans":[],"channels":[{"id":"voice","kind":"voice","posting":"moderators"}]});
        assert!(can_join_voice(&s, "owner", "voice"));
        assert!(can_join_voice(&s, "moderator", "voice"));
        assert!(!can_join_voice(&s, "member", "voice"));
        assert!(!can_join_voice(&s, "outsider", "voice"));
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    use crate::calls::test_support::*;
    use futures::executor::block_on;
    fn group(owner: &Identity, members: Vec<&str>, epoch: i64) -> Value {
        let mut g = json!({"id":format!("group:{}",uid(700)),"name":"Study group","admin":owner.public,"members":members,"epoch":epoch,"updatedAt":NOW});
        let text = protocol::js_json(&json!([
            "serotine:group:v3",
            g["id"],
            g["name"],
            g["admin"],
            g["members"],
            g["epoch"],
            g["updatedAt"]
        ]));
        g["signature"] = json!(owner.sign(&text));
        g
    }
    #[test]
    fn room_admission_pins_membership_epoch_and_linked_device() {
        block_on(async {
            let db = Db::new().await;
            let config = crate::Config::default();
            let ctx = context(&db, &config);
            let a = Identity::new(1);
            let b = Identity::new(2);
            let da = uid(101);
            let dbb = uid(102);
            let g = group(&a, vec![&a.public, &b.public], 1);
            assert!(valid_group_state(&g, NOW));
            let target = json!({"kind":"group","group":g});
            let room = room_id(&target);
            a.call(
                &ctx,
                "room:join",
                json!({"sessionId":da,"target":target,"mode":"voice","policy":"all"}),
            )
            .await
            .unwrap();
            let joined = b
                .call(
                    &ctx,
                    "room:join",
                    json!({"sessionId":dbb,"target":target,"mode":"voice","policy":"all"}),
                )
                .await
                .unwrap();
            assert_eq!(joined["room"]["participants"].as_array().unwrap().len(), 2);
            assert_eq!(
                b.call(
                    &ctx,
                    "room:join",
                    json!({"sessionId":uid(103),"target":target,"mode":"voice","policy":"all"})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            let next = json!({"kind":"group","group":group(&a,vec![&a.public],2)});
            let status = a
                .call(&ctx, "room:status", json!({"sessionId":da,"target":next}))
                .await
                .unwrap();
            assert_eq!(status["room"]["participants"].as_array().unwrap().len(), 1);
            assert_eq!(
                b.call(
                    &ctx,
                    "room:poll",
                    json!({"sessionId":dbb,"target":target,"after":0})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            let s = json!({"id":uid(704),"roomId":room,"sender":b.public,"recipient":a.public,"senderSession":dbb,"targetSession":da,"expiresAt":NOW+30_000,"encryptedData":"x".repeat(32)});
            assert_eq!(
                b.call(&ctx, "room:send", json!({"sessionId":dbb,"signal":s}))
                    .await
                    .unwrap_err()
                    .status,
                409
            );
            a.call(&ctx, "room:leave", json!({"sessionId":da,"roomId":room}))
                .await
                .unwrap();
            let saved = first(
                ctx.db,
                "SELECT stateJson,checkpointJson FROM CallRoomAuthority WHERE scopeId=?",
                vec![json!(room)],
            )
            .await
            .unwrap()
            .unwrap();
            assert!(saved["stateJson"].is_null());
            assert_eq!(
                a.call(
                    &ctx,
                    "room:join",
                    json!({"sessionId":da,"target":target,"mode":"voice","policy":"all"})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            execute(
                ctx.db,
                "INSERT INTO GroupAuthority(groupId,admin,terminalAt,createdAt) VALUES(?,?,?,?)",
                vec![
                    json!(format!("group:{}", uid(700))),
                    json!(a.public),
                    json!(NOW),
                    json!(NOW),
                ],
            )
            .await
            .unwrap();
            assert_eq!(
                a.call(
                    &ctx,
                    "room:join",
                    json!({"sessionId":da,"target":next,"mode":"voice","policy":"all"})
                )
                .await
                .unwrap_err()
                .status,
                403
            );
        });
    }
}

// Signed by Node WebCrypto with the original browser's v2 stateText contract.
#[cfg(test)]
mod browser_interoperability {
    use super::*;
    #[test]
    fn accepts_browser_signed_voice_membership_and_rejects_tampering() {
        let mut state: Value = serde_json::from_str(r#"{"id":"community:04d1549a65c3a332826886439194240b129f70ce6d9bf6cec5d7ab9fece0ab66b592f48e5ad9bab696397e038a5d76b31d1e7182ead01f638c84241de66b1de5aa:74b6c001-ae11-4fb9-8efa-837f9d033b41","owner":"04d1549a65c3a332826886439194240b129f70ce6d9bf6cec5d7ab9fece0ab66b592f48e5ad9bab696397e038a5d76b31d1e7182ead01f638c84241de66b1de5aa","name":"Reading group","description":"Discussion","epoch":1,"updatedAt":1800000000000,"members":["04d1549a65c3a332826886439194240b129f70ce6d9bf6cec5d7ab9fece0ab66b592f48e5ad9bab696397e038a5d76b31d1e7182ead01f638c84241de66b1de5aa"],"moderators":[],"bans":[],"channels":[{"id":"86887b48-b510-48a8-902f-77eb2fcf516e","name":"Study voice","posting":"members","kind":"voice"}],"admission":"direct","joiningPaused":false,"inviteGeneration":1,"version":2,"coOwners":[],"transfers":[],"signer":"04d1549a65c3a332826886439194240b129f70ce6d9bf6cec5d7ab9fece0ab66b592f48e5ad9bab696397e038a5d76b31d1e7182ead01f638c84241de66b1de5aa","deleted":false,"signature":"d90ad605a3b0141fe061fe275f12bdb7e53659f091ce69342b03efc9373964f5d2f53fc9148b9c89dea5a3c71c0527fd07c189b17d48833467a77a0cecc28e18"}"#).unwrap();
        assert!(valid_community_state(&state, 1_800_000_000_000));
        assert!(can_join_voice(
            &state,
            strv(&state["owner"]),
            "86887b48-b510-48a8-902f-77eb2fcf516e"
        ));
        state["channels"][0]["posting"] = json!("moderators");
        assert!(!valid_community_state(&state, 1_800_000_000_000));
    }
}

// Generated through WebCrypto using the browser's v4 group/admission contracts.
#[cfg(test)]
mod modern_group_interoperability {
    use super::*;
    use crate::calls::test_support::*;
    use futures::executor::block_on;
    #[test]
    fn modern_groups_require_acceptance_and_preserve_terminal_checkpoints() {
        block_on(async {
            let fixtures: Value = serde_json::from_str(r#"{"valid":{"id":"group:b630d7a5-4b80-4a90-8299-83e90d0226ae","name":"Accepted group","admin":"04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","members":["04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","0453b40ec4026908d64aeb78c2766d4a90f8421c03b2726c6d57c7196153e2153b77bee75277a224bbb84963dfd5ea1c2ff9d9986b688a82297e145374df3be570"],"epoch":1,"updatedAt":1800000000000,"protocol":2,"admissions":[{"invitation":{"id":"13a42194-ffec-49c9-aa20-38a30b81e6a0","groupId":"group:b630d7a5-4b80-4a90-8299-83e90d0226ae","admin":"04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","invitee":"0453b40ec4026908d64aeb78c2766d4a90f8421c03b2726c6d57c7196153e2153b77bee75277a224bbb84963dfd5ea1c2ff9d9986b688a82297e145374df3be570","createdAt":1799999999000,"expiresAt":1800000060000,"signature":"1308e49044ca96ca19f0f4e8ac60bf94d2007fca4e930224adccb26407b3a998813af01b83e0cab8fd9db65a5569c463e6097d66820ea07ec6144a4c7ec7e02c"},"acceptedAt":1800000000000,"signature":"fb4ad417313b4879347bc694a97c059cae9f397a12657397dde6c240f12c83b9b46486b355c3de74095ebdb3fc82539bfb2530beb5f2dea078d7d0a5c74de992"}],"legacyMembers":[],"consumedInvitations":["13a42194-ffec-49c9-aa20-38a30b81e6a0"],"deleted":false,"signature":"8fc03a05804ae38f9dd2a29867424c207c1a4edef9c294e334e25fb4606e4898d8544f23b4b876727d7af575bd6eae43b8fbdcb5ee5770aa8a90a5e98e17ba08"},"missing":{"id":"group:b630d7a5-4b80-4a90-8299-83e90d0226ae","name":"Accepted group","admin":"04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","members":["04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","0453b40ec4026908d64aeb78c2766d4a90f8421c03b2726c6d57c7196153e2153b77bee75277a224bbb84963dfd5ea1c2ff9d9986b688a82297e145374df3be570"],"epoch":1,"updatedAt":1800000000000,"protocol":2,"admissions":[],"legacyMembers":[],"consumedInvitations":["13a42194-ffec-49c9-aa20-38a30b81e6a0"],"deleted":false,"signature":"2e565ba6c6e54acbb3cde423642259c4ffaf754e9e6e60eabd7f6f1809bcaae038e0e8b5c3b3392241445e83e5b8c796ff6c0606b5b0244a7b8970d6640e4edd"},"deleted":{"id":"group:b630d7a5-4b80-4a90-8299-83e90d0226ae","name":"Accepted group","admin":"04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","members":["04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","0453b40ec4026908d64aeb78c2766d4a90f8421c03b2726c6d57c7196153e2153b77bee75277a224bbb84963dfd5ea1c2ff9d9986b688a82297e145374df3be570"],"epoch":2,"updatedAt":1800000000000,"protocol":2,"admissions":[{"invitation":{"id":"13a42194-ffec-49c9-aa20-38a30b81e6a0","groupId":"group:b630d7a5-4b80-4a90-8299-83e90d0226ae","admin":"04dd2e6bd4d41d4aac7cddd94d74bcf7dc6ce8df3cb2f59f70f9b625d77bf71d79e3e81ffb3efbdce81d588708b6835afbfef4e91b2f85fa3745f74db67f803fc2","invitee":"0453b40ec4026908d64aeb78c2766d4a90f8421c03b2726c6d57c7196153e2153b77bee75277a224bbb84963dfd5ea1c2ff9d9986b688a82297e145374df3be570","createdAt":1799999999000,"expiresAt":1800000060000,"signature":"1308e49044ca96ca19f0f4e8ac60bf94d2007fca4e930224adccb26407b3a998813af01b83e0cab8fd9db65a5569c463e6097d66820ea07ec6144a4c7ec7e02c"},"acceptedAt":1800000000000,"signature":"fb4ad417313b4879347bc694a97c059cae9f397a12657397dde6c240f12c83b9b46486b355c3de74095ebdb3fc82539bfb2530beb5f2dea078d7d0a5c74de992"}],"legacyMembers":[],"consumedInvitations":["13a42194-ffec-49c9-aa20-38a30b81e6a0"],"deleted":true,"signature":"cc81418e9b02f72d9ac671cfa4326b41e60203af98f2a5834323ce8c624c083906cd80bbc5878a4cf22652e2efbf572fe3737a0a2a5471d050b2ef066d1f320d"}}"#).unwrap();
            assert!(valid_group_state(&fixtures["valid"], NOW));
            assert!(!valid_group_state(&fixtures["missing"], NOW));
            assert!(valid_group_state(&fixtures["deleted"], NOW));
            let db = Db::new().await;
            let config = crate::Config::default();
            let ctx = context(&db, &config);
            let current = json!({"kind":"group","group":fixtures["valid"]});
            let terminal = json!({"kind":"group","group":fixtures["deleted"]});
            let admin = strv(&fixtures["valid"]["admin"]);
            checkpoint(&ctx, &current, admin, true).await.unwrap();
            checkpoint(&ctx, &terminal, admin, true).await.unwrap();
            assert_eq!(
                checkpoint(&ctx, &current, admin, false)
                    .await
                    .unwrap_err()
                    .status,
                409
            );
        });
    }
}

#[cfg(test)]
mod browser_handoff_interoperability {
    use super::*;
    #[test]
    fn webcrypto_handoff_allows_only_exact_departing_owner_snapshot() {
        let fixture: Value=serde_json::from_str(r#"{"handoff":{"id":"community:040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b:b630d7a5-4b80-4a90-8299-83e90d0226ae","owner":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","name":"Transferred group","description":"Voice","epoch":2,"updatedAt":1800000000000,"members":["040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335"],"moderators":[],"bans":[],"channels":[{"id":"13a42194-ffec-49c9-aa20-38a30b81e6a0","name":"Study voice","posting":"members","kind":"voice"}],"admission":"direct","joiningPaused":false,"inviteGeneration":2,"version":2,"coOwners":[],"signer":"040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","deleted":false,"transfers":[{"from":"040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","to":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","epoch":2,"previous":"","stateHash":"6c9523b76f6463b76c591e10149909c5f9de7b0fa29420243f6b70b628757dcc","signature":"fa0c3968c09157289658d0d3fe49e69aeb75f526fd9a396101cdccbaa9b1f20d0f7fbe189a6ad05450219da91b6581c97da5008e2b573e2b67132cab2bb5c4ba"}],"signature":"b02a9f495466938fd1a71e16b6e1ab301a786ae48ec1083efe2cbd098bd6edfabcca4d37bc8cab100bf9533333ac6db383f6a55072b0cafc7f45f64501cfb9ab"},"successor":{"id":"community:040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b:b630d7a5-4b80-4a90-8299-83e90d0226ae","owner":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","name":"Transferred group","description":"Voice","epoch":3,"updatedAt":1800000000000,"members":["040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335"],"moderators":[],"bans":[],"channels":[{"id":"13a42194-ffec-49c9-aa20-38a30b81e6a0","name":"Study voice","posting":"members","kind":"voice"}],"admission":"direct","joiningPaused":false,"inviteGeneration":2,"version":2,"coOwners":[],"signer":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","deleted":false,"transfers":[{"from":"040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","to":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","epoch":2,"previous":"","stateHash":"6c9523b76f6463b76c591e10149909c5f9de7b0fa29420243f6b70b628757dcc","signature":"fa0c3968c09157289658d0d3fe49e69aeb75f526fd9a396101cdccbaa9b1f20d0f7fbe189a6ad05450219da91b6581c97da5008e2b573e2b67132cab2bb5c4ba"}],"signature":"76f4fef6e92aeba5931db5395ec0ff24e069e0942da767bd0f0253ec90f97017a748d9e63f916021faaf4cd0abe1beb3620ff27428b288df2f2a8ddbd1d1e471"},"formerOwner":{"id":"community:040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b:b630d7a5-4b80-4a90-8299-83e90d0226ae","owner":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","name":"Transferred group","description":"Voice","epoch":3,"updatedAt":1800000000000,"members":["040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335"],"moderators":[],"bans":[],"channels":[{"id":"13a42194-ffec-49c9-aa20-38a30b81e6a0","name":"Study voice","posting":"members","kind":"voice"}],"admission":"direct","joiningPaused":false,"inviteGeneration":2,"version":2,"coOwners":[],"signer":"040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","deleted":false,"transfers":[{"from":"040de402f2380d17f0a0800b0b15fdb138a5d3f096d7a6b75326e2ffa313f3c7c642cf8a61c766d82e91df7d5da7b7b96b7f3d91909f5e6cece882e85df0439f1b","to":"042a218f60ca96a55804cf404eb514c80641dde88535b147882870a1c227bb7faef281390403a1cf01a34fbd8f263308ca8cb4d14328f8482cf385e93cd5bd4335","epoch":2,"previous":"","stateHash":"6c9523b76f6463b76c591e10149909c5f9de7b0fa29420243f6b70b628757dcc","signature":"fa0c3968c09157289658d0d3fe49e69aeb75f526fd9a396101cdccbaa9b1f20d0f7fbe189a6ad05450219da91b6581c97da5008e2b573e2b67132cab2bb5c4ba"}],"signature":"777b8e99147dc2fa1c447e985966e768f9912fc2ee282b2595dc9620d9da35019043d06993bec2e40542484984a886063b6d75b7a670f91e8b5ceeb6747b8111"}}"#).unwrap();
        assert!(valid_community_state(
            &fixture["handoff"],
            1_800_000_000_000
        ));
        assert!(valid_community_state(
            &fixture["successor"],
            1_800_000_000_000
        ));
        assert!(!valid_community_state(
            &fixture["formerOwner"],
            1_800_000_000_000
        ));
    }
}
