//! Authenticated transient call signaling. The relay never receives call media.
use crate::{
    Context, Error, Result, auth,
    protocol::{self, RequestProof},
    rooms,
    storage::{execute, first, rows},
};
use async_trait::async_trait;
use serde_json::{Value, json};
use std::collections::HashSet;

pub const CLOCK_SKEW_MS: i64 = 5_000;
pub const INVITE_TTL_MS: i64 = 40_000;
pub const SIGNAL_TTL_MS: i64 = 30_000;
pub const PRESENCE_TTL_MS: i64 = 120_000;
pub const LEASE_TTL_MS: i64 = 120_000;
pub const PAGE_SIZE: i64 = 64;
pub const PACKET_LIMIT: usize = 96_000;
const TERMINAL_TTL_MS: i64 = 120_000;
const COLUMNS: &str = "callId, caller, recipient, callerSession, recipientSession, status, createdAt, inviteExpiresAt, expiresAt, reason, noHistory";

#[async_trait(?Send)]
pub trait CallConfigurationProvider {
    async fn configuration(&self, now: i64) -> Result<Value>;
}
pub(crate) fn invalid() -> Error {
    Error::bad("Invalid calling request. Reload Serotine and retry.")
}
pub(crate) fn strv(value: &Value) -> &str {
    value.as_str().unwrap_or("")
}
pub(crate) fn number(value: &Value) -> i64 {
    protocol::integer(value).unwrap_or(0)
}
pub(crate) fn shape(value: &Value, required: &[&str]) -> Result<()> {
    if protocol::exact(value, required, &[]) {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn uniq(value: &Value) -> Value {
    let mut seen = HashSet::new();
    json!(
        value
            .as_array()
            .into_iter()
            .flatten()
            .filter(|v| seen.insert((*v).clone()))
            .collect::<Vec<_>>()
    )
}
fn normalize_session(mut value: Value) -> Value {
    value["noHistory"] = json!(
        value["noHistory"]
            .as_bool()
            .unwrap_or_else(|| number(&value["noHistory"]) != 0)
    );
    value
}
pub fn encrypted_signal(value: &Value) -> bool {
    value.is_object()
        && protocol::id(strv(&value["id"]))
        && protocol::id(strv(&value["callId"]))
        && protocol::public_key(strv(&value["sender"]))
        && protocol::public_key(strv(&value["recipient"]))
        && value["sender"] != value["recipient"]
        && protocol::id(strv(&value["senderSession"]))
        && (value["targetSession"].is_null() && value.get("targetSession").is_some()
            || protocol::id(strv(&value["targetSession"])))
        && protocol::integer(&value["expiresAt"]).is_some()
        && value["encryptedData"]
            .as_str()
            .is_some_and(|s| (32..=PACKET_LIMIT).contains(&s.encode_utf16().count()))
}
fn reason(value: &Value) -> bool {
    matches!(
        strv(value),
        "ended" | "cancelled" | "declined" | "busy" | "unanswered" | "failed"
    )
}

pub async fn authorize(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<()> {
    auth::verify_request(action, data, proof, ctx.now)?;
    if first(
        ctx.db,
        "SELECT 1 FROM RetiredIdentity WHERE publicKey = ?",
        vec![json!(proof.public_key)],
    )
    .await?
    .is_some()
    {
        return Err(Error::new(
            403,
            "This identity has been retired. Use your current address.",
        ));
    }
    execute(ctx.db, "DELETE FROM RequestNonce WHERE rowid IN (SELECT rowid FROM RequestNonce WHERE expiresAt < ? LIMIT 256)", vec![json!(ctx.now)]).await?;
    let used = execute(ctx.db, "INSERT OR IGNORE INTO RequestNonce(publicKey, nonce, action, expiresAt) VALUES (?, ?, ?, ?)",
        vec![json!(proof.public_key), json!(proof.nonce), json!(action), json!(ctx.now.max(proof.timestamp) + 60_000)]).await?;
    if used != 1 {
        return Err(Error::new(
            409,
            "This calling request was already used. Retry the action.",
        ));
    }
    let count = first(ctx.db, "SELECT COUNT(*) AS count FROM RequestNonce WHERE publicKey = ? AND action = ? AND expiresAt > ?",
        vec![json!(proof.public_key), json!(action), json!(ctx.now)]).await?.map(|v| number(&v["count"])).unwrap_or(0);
    let limit = match action {
        "call:invite" => 6,
        "call:configuration" | "call:socket" => 30,
        _ => 600,
    };
    if count > limit {
        return Err(Error::new(
            429,
            "Too many calling requests. Wait a minute and retry.",
        ));
    }
    cleanup(ctx).await
}
pub async fn cleanup(ctx: &Context<'_>) -> Result<()> {
    execute(ctx.db, "UPDATE CallSession SET status = 'ended', reason = CASE WHEN status = 'ringing' THEN 'unanswered' ELSE 'failed' END, expiresAt = ? WHERE callId IN (SELECT callId FROM CallSession WHERE status != 'ended' AND (expiresAt <= ? OR caller IN (SELECT publicKey FROM RetiredIdentity) OR recipient IN (SELECT publicKey FROM RetiredIdentity)) LIMIT 128)", vec![json!(ctx.now), json!(ctx.now)]).await?;
    execute(ctx.db, "DELETE FROM CallSignal WHERE sequence IN (SELECT sequence FROM CallSignal WHERE expiresAt <= ? OR callId IN (SELECT callId FROM CallSession WHERE status = 'ended') LIMIT 256)", vec![json!(ctx.now)]).await?;
    execute(ctx.db, "DELETE FROM CallSession WHERE callId IN (SELECT callId FROM CallSession WHERE status = 'ended' AND expiresAt <= ? LIMIT 128)", vec![json!(ctx.now - TERMINAL_TTL_MS)]).await?;
    execute(ctx.db, "DELETE FROM CallPresence WHERE rowid IN (SELECT rowid FROM CallPresence WHERE expiresAt <= ? LIMIT 128)", vec![json!(ctx.now)]).await?;
    Ok(())
}
async fn session(ctx: &Context<'_>, call_id: &str, public_key: &str) -> Result<Value> {
    Ok(first(
        ctx.db,
        &format!(
            "SELECT {COLUMNS} FROM CallSession WHERE callId = ? AND (caller = ? OR recipient = ?)"
        ),
        vec![json!(call_id), json!(public_key), json!(public_key)],
    )
    .await?
    .map(normalize_session)
    .unwrap_or(Value::Null))
}
fn notification(session: &Value) -> Value {
    if session.is_null() {
        json!([])
    } else {
        json!([session["caller"], session["recipient"]])
    }
}
async fn touch(ctx: &Context<'_>, public_key: &str, device: &str) -> Result<()> {
    for (side, other) in [("caller", "recipient"), ("recipient", "caller")] {
        execute(ctx.db, &format!("UPDATE CallSession SET {side}AliveUntil = ?, expiresAt = MIN(?, {other}AliveUntil) WHERE {side} = ? AND {side}Session = ? AND status = 'active' AND expiresAt > ?"),
            vec![json!(ctx.now + LEASE_TTL_MS), json!(ctx.now + LEASE_TTL_MS), json!(public_key), json!(device), json!(ctx.now)]).await?;
    }
    Ok(())
}

pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    if action.starts_with("room:") {
        return rooms::handle(ctx, action, data, proof).await;
    }
    if !data.is_object()
        || !matches!(
            action,
            "call:heartbeat"
                | "call:capability"
                | "call:invite"
                | "call:claim"
                | "call:send"
                | "call:poll"
                | "call:finish"
                | "call:configuration"
                | "call:socket"
        )
        || !protocol::id(strv(&data["sessionId"]))
    {
        return Err(invalid());
    }
    let device = strv(&data["sessionId"]);
    let me = proof.public_key.as_str();
    let now = ctx.now;
    authorize(ctx, action, data, proof).await?;
    match action {
        "call:socket" => {
            shape(data, &["sessionId"])?;
            Ok(json!({"success":true,"publicKey":me,"sessionId":device}))
        }
        "call:heartbeat" => {
            shape(data, &["sessionId", "peers", "incomingPeers"])?;
            let peers = data["peers"].as_array().ok_or_else(invalid)?;
            let incoming = data["incomingPeers"].as_array().ok_or_else(invalid)?;
            if peers.len() > 500
                || peers
                    .iter()
                    .any(|v| !protocol::public_key(strv(v)) || strv(v) == me)
                || incoming.len() > 500
                || incoming
                    .iter()
                    .any(|v| !v.is_string() || !peers.contains(v))
            {
                return Err(invalid());
            }
            execute(ctx.db, "INSERT INTO CallPresence(publicKey, sessionId, peers, incomingPeers, expiresAt) SELECT ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM CallPresence WHERE publicKey = ?) < 16 OR EXISTS(SELECT 1 FROM CallPresence WHERE publicKey = ? AND sessionId = ?) ON CONFLICT(publicKey,sessionId) DO UPDATE SET peers = excluded.peers, incomingPeers = excluded.incomingPeers, expiresAt = excluded.expiresAt",
                vec![json!(me), json!(device), json!(protocol::js_json(&uniq(&data["peers"]))), json!(protocol::js_json(&uniq(&data["incomingPeers"]))), json!(now + PRESENCE_TTL_MS), json!(me), json!(me), json!(device)]).await?;
            touch(ctx, me, device).await?;
            Ok(json!({"success":true}))
        }
        "call:configuration" => {
            shape(data, &["sessionId", "policy"])?;
            match strv(&data["policy"]) {
                "all" => {},
                "relay" => return Err(Error::new(409, "Calling now chooses direct or managed TURN routes automatically. Reload Serotine to update calling.").with_code("direct-only")),
                _ => return Err(invalid()),
            }
            let mut value = configuration(ctx).await;
            value["success"] = json!(true);
            Ok(value)
        }
        "call:capability" => {
            shape(data, &["sessionId", "peer"])?;
            if !protocol::public_key(strv(&data["peer"])) || strv(&data["peer"]) == me {
                return Err(invalid());
            }
            let available = first(ctx.db, "SELECT 1 FROM CallPresence p WHERE publicKey = ? AND expiresAt > ? AND EXISTS(SELECT 1 FROM json_each(p.incomingPeers) WHERE value = ?) AND NOT EXISTS(SELECT 1 FROM RetiredIdentity WHERE publicKey = ?) LIMIT 1",
                vec![data["peer"].clone(), json!(now), json!(me), data["peer"].clone()]).await?.is_some();
            let busy = available && first(ctx.db, "SELECT 1 FROM CallSession WHERE (caller = ? OR recipient = ?) AND status != 'ended' AND expiresAt > ? UNION ALL SELECT 1 FROM CallRoomMember WHERE publicKey = ? AND expiresAt > ? LIMIT 1",
                vec![data["peer"].clone(), data["peer"].clone(), json!(now), data["peer"].clone(), json!(now)]).await?.is_some();
            Ok(json!({"success":true,"available":available,"busy":busy}))
        }
        "call:invite" => {
            shape(data, &["sessionId", "signal", "noHistory"])?;
            let s = &data["signal"];
            if !encrypted_signal(s)
                || !data["noHistory"].is_boolean()
                || strv(&s["sender"]) != me
                || strv(&s["senderSession"]) != device
                || !s["targetSession"].is_null()
                || number(&s["expiresAt"]) <= now
                || number(&s["expiresAt"]) > now + INVITE_TTL_MS + CLOCK_SKEW_MS
            {
                return Err(invalid());
            }
            crate::v5::check_call_signal(ctx, s).await?;
            let inserted = execute(ctx.db, "INSERT INTO CallSession(callId, caller, recipient, callerSession, recipientSession, status, createdAt, inviteExpiresAt, expiresAt, callerAliveUntil, recipientAliveUntil, reason, noHistory) SELECT ?, ?, ?, ?, NULL, 'ringing', ?, ?, ?, ?, ?, NULL, ? WHERE NOT EXISTS(SELECT 1 FROM CallSession WHERE status != 'ended' AND expiresAt > ? AND (caller IN (?, ?) OR recipient IN (?, ?))) AND NOT EXISTS(SELECT 1 FROM CallRoomMember WHERE expiresAt > ? AND publicKey IN (?, ?)) AND NOT EXISTS(SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?)) AND EXISTS(SELECT 1 FROM CallPresence p WHERE publicKey = ? AND expiresAt > ? AND EXISTS(SELECT 1 FROM json_each(p.incomingPeers) WHERE value = ?)) AND EXISTS(SELECT 1 FROM CallPresence p WHERE publicKey = ? AND sessionId = ? AND expiresAt > ? AND EXISTS(SELECT 1 FROM json_each(p.peers) WHERE value = ?)) ON CONFLICT(callId) DO NOTHING",
                vec![s["callId"].clone(), json!(me), s["recipient"].clone(), json!(device), json!(now), s["expiresAt"].clone(), s["expiresAt"].clone(), s["expiresAt"].clone(), s["expiresAt"].clone(), json!(i64::from(data["noHistory"].as_bool().unwrap_or(false))),
                    json!(now), json!(me), s["recipient"].clone(), json!(me), s["recipient"].clone(), json!(now), json!(me), s["recipient"].clone(), json!(me), s["recipient"].clone(), s["recipient"].clone(), json!(now), json!(me), json!(me), json!(device), json!(now), s["recipient"].clone()]).await?;
            if inserted != 1 {
                return Err(Error::new(
                    409,
                    "Calling is unavailable, or one participant is already in a call. Both people need Serotine open with calling allowed.",
                ));
            }
            if let Err(error) = insert_signal(ctx, s, true).await {
                execute(ctx.db, "UPDATE CallSession SET status = 'ended', reason = 'failed', expiresAt = ? WHERE callId = ? AND caller = ? AND callerSession = ? AND status = 'ringing'",
                    vec![json!(now), s["callId"].clone(), json!(me), json!(device)]).await?;
                return Err(error);
            }
            let state = session(ctx, strv(&s["callId"]), me).await?;
            Ok(json!({"success":true,"_notify":notification(&state),"session":state}))
        }
        "call:claim" => {
            shape(data, &["sessionId", "callId", "noHistory"])?;
            if !protocol::id(strv(&data["callId"])) || !data["noHistory"].is_boolean() {
                return Err(invalid());
            }
            let claim = execute(ctx.db, "UPDATE CallSession SET status = 'active', recipientSession = ?, callerAliveUntil = ?, recipientAliveUntil = ?, expiresAt = ?, noHistory = MAX(noHistory, ?) WHERE callId = ? AND recipient = ? AND status = 'ringing' AND expiresAt > ? AND inviteExpiresAt > ? AND EXISTS(SELECT 1 FROM CallPresence p WHERE p.publicKey = ? AND p.sessionId = ? AND p.expiresAt > ? AND EXISTS(SELECT 1 FROM json_each(p.incomingPeers) WHERE value = CallSession.caller))",
                vec![json!(device), json!(now + LEASE_TTL_MS), json!(now + LEASE_TTL_MS), json!(now + LEASE_TTL_MS), json!(i64::from(data["noHistory"].as_bool().unwrap_or(false))), data["callId"].clone(), json!(me), json!(now), json!(now), json!(me), json!(device), json!(now)]).await?;
            if claim != 1 {
                return Err(Error::new(
                    409,
                    "This call expired or was already answered on another device.",
                ));
            }
            let state = session(ctx, strv(&data["callId"]), me).await?;
            Ok(json!({"success":true,"_notify":notification(&state),"session":state}))
        }
        "call:send" => {
            shape(data, &["sessionId", "signal", "noHistory"])?;
            let s = &data["signal"];
            if !data["noHistory"].is_boolean()
                || !encrypted_signal(s)
                || strv(&s["sender"]) != me
                || strv(&s["senderSession"]) != device
                || s["targetSession"].is_null()
                || number(&s["expiresAt"]) <= now
                || number(&s["expiresAt"]) > now + SIGNAL_TTL_MS + CLOCK_SKEW_MS
            {
                return Err(invalid());
            }
            crate::v5::check_call_signal(ctx, s).await?;
            if data["noHistory"] == true {
                execute(ctx.db, "UPDATE CallSession SET noHistory = 1 WHERE callId = ? AND ((caller = ? AND callerSession = ?) OR (recipient = ? AND recipientSession = ?))",
                    vec![s["callId"].clone(), json!(me), json!(device), json!(me), json!(device)]).await?;
            }
            insert_signal(ctx, s, false).await?;
            Ok(json!({"success":true,"_notify":[me,s["recipient"]]}))
        }
        "call:finish" => {
            shape(data, &["sessionId", "callId", "reason", "noHistory"])?;
            if !protocol::id(strv(&data["callId"]))
                || !reason(&data["reason"])
                || !data["noHistory"].is_boolean()
            {
                return Err(invalid());
            }
            let ended = execute(ctx.db, "UPDATE CallSession SET status = 'ended', reason = CASE WHEN status = 'ended' THEN reason ELSE ? END, expiresAt = CASE WHEN status = 'ended' THEN expiresAt ELSE ? END, noHistory = MAX(noHistory, ?) WHERE callId = ? AND ((caller = ? AND callerSession = ?) OR (recipient = ? AND (recipientSession = ? OR recipientSession IS NULL)))",
                vec![data["reason"].clone(), json!(now), json!(i64::from(data["noHistory"].as_bool().unwrap_or(false))), data["callId"].clone(), json!(me), json!(device), json!(me), json!(device)]).await?;
            if ended != 1 {
                let current = session(ctx, strv(&data["callId"]), me).await?;
                if current.is_null() || current["status"] != "ended" {
                    return Err(Error::new(
                        409,
                        "This call belongs to another device or is no longer available.",
                    ));
                }
            }
            execute(
                ctx.db,
                "DELETE FROM CallSignal WHERE callId = ?",
                vec![data["callId"].clone()],
            )
            .await?;
            let state = session(ctx, strv(&data["callId"]), me).await?;
            Ok(json!({"success":true,"_notify":notification(&state),"session":state}))
        }
        _ => {
            shape(data, &["sessionId", "after"])?;
            if !protocol::integer(&data["after"]).is_some_and(|n| n >= 0) {
                return Err(invalid());
            }
            touch(ctx, me, device).await?;
            let signals = rows(ctx.db, "SELECT e.* FROM CallSignal e JOIN CallSession c ON c.callId = e.callId WHERE e.recipient = ? AND e.sequence > ? AND e.expiresAt > ? AND c.status != 'ended' AND c.expiresAt > ? AND ((e.targetSession = ? AND c.status = 'active') OR (e.targetSession IS NULL AND c.status = 'ringing' AND EXISTS(SELECT 1 FROM CallPresence p WHERE p.publicKey = ? AND p.sessionId = ? AND p.expiresAt > ? AND EXISTS(SELECT 1 FROM json_each(p.incomingPeers) WHERE value = e.sender)))) ORDER BY e.sequence ASC LIMIT ?",
                vec![json!(me), data["after"].clone(), json!(now), json!(now), json!(device), json!(me), json!(device), json!(now), json!(PAGE_SIZE)]).await?;
            let sessions: Vec<_> = rows(ctx.db, &format!("SELECT {COLUMNS} FROM CallSession WHERE caller = ? OR recipient = ? ORDER BY createdAt DESC LIMIT 32"), vec![json!(me), json!(me)]).await?.into_iter().map(normalize_session).collect();
            let cursor = signals
                .last()
                .map(|s| s["sequence"].clone())
                .unwrap_or_else(|| data["after"].clone());
            Ok(json!({"success":true,"sessions":sessions,"signals":signals,"nextCursor":cursor}))
        }
    }
}

async fn insert_signal(ctx: &Context<'_>, s: &Value, invite: bool) -> Result<()> {
    let flag = json!(i64::from(invite));
    let inserted = execute(ctx.db, "INSERT INTO CallSignal(id, callId, sender, recipient, senderSession, targetSession, expiresAt, encryptedData) SELECT ?, ?, ?, ?, ?, ?, ?, ? FROM CallSession c WHERE c.callId = ? AND c.expiresAt > ? AND ((? = 1 AND c.status = 'ringing' AND c.caller = ? AND c.recipient = ? AND c.callerSession = ?) OR (? = 0 AND c.status = 'active' AND ((c.caller = ? AND c.callerSession = ? AND c.recipient = ? AND c.recipientSession = ?) OR (c.recipient = ? AND c.recipientSession = ? AND c.caller = ? AND c.callerSession = ?)))) AND (SELECT COUNT(*) FROM CallSignal WHERE callId = ?) < 512 AND NOT EXISTS(SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?)) ON CONFLICT(id) DO NOTHING",
        vec![s["id"].clone(), s["callId"].clone(), s["sender"].clone(), s["recipient"].clone(), s["senderSession"].clone(), s["targetSession"].clone(), s["expiresAt"].clone(), s["encryptedData"].clone(), s["callId"].clone(), json!(ctx.now), flag.clone(), s["sender"].clone(), s["recipient"].clone(), s["senderSession"].clone(), flag, s["sender"].clone(), s["senderSession"].clone(), s["recipient"].clone(), s["targetSession"].clone(), s["sender"].clone(), s["senderSession"].clone(), s["recipient"].clone(), s["targetSession"].clone(), s["callId"].clone(), s["sender"].clone(), s["recipient"].clone()]).await?;
    if inserted != 1 {
        return Err(Error::new(
            409,
            "This call signal is stale, already used, or belongs to another device.",
        ));
    }
    Ok(())
}

pub fn valid_stun_url(value: &str) -> bool {
    if value.len() > 512 {
        return false;
    }
    let endpoint = value
        .strip_prefix("stun:")
        .or_else(|| value.strip_prefix("stuns:"));
    let Some(endpoint) = endpoint else {
        return false;
    };
    if endpoint.is_empty()
        || endpoint
            .chars()
            .any(|c| c.is_whitespace() || "/?#@".contains(c))
    {
        return false;
    }
    let (host, port) = if endpoint.starts_with('[') {
        let Some(end) = endpoint.find(']') else {
            return false;
        };
        if endpoint[1..end].parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        let rest = &endpoint[end + 1..];
        (
            &endpoint[..=end],
            if rest.is_empty() {
                None
            } else {
                rest.strip_prefix(':')
            },
        )
    } else if let Some((host, port)) = endpoint.rsplit_once(':') {
        (host, Some(port))
    } else {
        (endpoint, None)
    };
    if endpoint.starts_with('[') && endpoint.len() > host.len() && port.is_none() {
        return false;
    }
    if let Some(port) = port
        && (port.is_empty()
            || port.len() > 5
            || !port.bytes().all(|b| b.is_ascii_digit())
            || !port.parse::<u32>().is_ok_and(|n| (1..=65535).contains(&n)))
    {
        return false;
    }
    host.starts_with('[')
        || host.len() <= 253
            && host.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && label
                        .bytes()
                        .all(|b| b.is_ascii_alphanumeric() || b == b'-')
                    && label.as_bytes()[0].is_ascii_alphanumeric()
                    && label.as_bytes()[label.len() - 1].is_ascii_alphanumeric()
            })
}

pub fn validate_ice_servers(value: &Value) -> Option<Value> {
    let servers = value.as_array()?;
    if servers.len() > 8 {
        return None;
    }
    let mut output = Vec::new();
    for server in servers {
        if !protocol::exact(
            server,
            &["urls"],
            &["username", "credential", "credentialType"],
        ) {
            return None;
        }
        let urls = match &server["urls"] {
            Value::Array(v) => v.clone(),
            Value::String(v) => vec![json!(v)],
            _ => return None,
        };
        if urls.is_empty()
            || urls.len() > 8
            || urls
                .iter()
                .any(|u| u.as_str().is_none_or(|s| s.len() > 512))
        {
            return None;
        }
        let has_turn = urls
            .iter()
            .any(|u| strv(u).starts_with("turn:") || strv(u).starts_with("turns:"));
        if has_turn {
            for url in &urls {
                let endpoint = strv(url)
                    .strip_prefix("turn:")
                    .or_else(|| strv(url).strip_prefix("turns:"))?;
                let (host, transport) = endpoint.split_once("?transport=")?;
                if !matches!(
                    host,
                    "turn.cloudflare.com:3478"
                        | "turn.cloudflare.com:5349"
                        | "turn.cloudflare.com:443"
                        | "turn.cloudflare.com:80"
                ) || !matches!(transport, "udp" | "tcp")
                {
                    return None;
                }
            }
            if ["username", "credential"].iter().any(|k| {
                server[*k]
                    .as_str()
                    .is_none_or(|s| s.is_empty() || s.encode_utf16().count() > 512)
            }) || server
                .get("credentialType")
                .is_some_and(|v| v != "password")
            {
                return None;
            }
            output.push(json!({"urls":urls,"username":server["username"],"credential":server["credential"]}));
        } else {
            if urls.iter().any(|u| !valid_stun_url(strv(u)))
                || ["username", "credential", "credentialType"]
                    .iter()
                    .any(|k| server.get(*k).is_some())
            {
                return None;
            }
            output.push(json!({"urls":urls}));
        }
    }
    Some(json!(output))
}

pub fn fallback_configuration(stun_urls: &[String], now: i64, status: &str) -> Value {
    let mut seen = HashSet::new();
    let urls: Vec<_> = stun_urls
        .iter()
        .map(|s| s.trim())
        .filter(|s| valid_stun_url(s) && seen.insert((*s).to_owned()))
        .take(4)
        .collect();
    let ice = if urls.is_empty() {
        json!([])
    } else {
        json!([{"urls":urls}])
    };
    json!({"iceServers":ice,"relayAvailable":false,"turnStatus":status,"expiresAt":now+60_000})
}

async fn configuration(ctx: &Context<'_>) -> Value {
    let Some(provider) = ctx.call_configuration else {
        return fallback_configuration(&ctx.config.stun_urls, ctx.now, "not-configured");
    };
    if let Ok(mut value) = provider.configuration(ctx.now).await
        && let Some(servers) = validate_ice_servers(&value["iceServers"])
        && value["relayAvailable"].is_boolean()
        && protocol::integer(&value["expiresAt"])
            .is_some_and(|n| n > ctx.now && n <= ctx.now + 3_600_000)
        && matches!(
            strv(&value["turnStatus"]),
            "ready" | "not-configured" | "unavailable"
        )
    {
        value["iceServers"] = servers;
        return value;
    }
    fallback_configuration(&ctx.config.stun_urls, ctx.now, "unavailable")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stun_urls_do_not_allow_credentials_or_non_network_urls() {
        for value in [
            "stun:stun.cloudflare.com:3478",
            "stuns:example.org:443",
            "stun:[2001:db8::1]:3478",
        ] {
            assert!(valid_stun_url(value), "{value}");
        }
        for value in [
            "https://example.org",
            "stun:user@example.org",
            "stun:example.org/path",
            "stun:example.org:0",
            "stun:example.org:65536",
            "stun:[not-ip]",
            "stun:[::1]evil",
        ] {
            assert!(!valid_stun_url(value), "{value}");
        }
    }
    #[test]
    fn managed_turn_configuration_stays_provider_scoped() {
        assert!(validate_ice_servers(&json!([{"urls":["turn:turn.cloudflare.com:3478?transport=udp"],"username":"ephemeral","credential":"ephemeral"}])).is_some());
        assert!(validate_ice_servers(&json!([{"urls":["turn:example.org:3478?transport=udp"],"username":"x","credential":"y"}])).is_none());
        assert!(
            validate_ice_servers(&json!([{"urls":"stun:example.org:3478","credential":"secret"}]))
                .is_none()
        );
    }
}

#[cfg(test)]
pub(crate) mod test_support {
    use super::*;
    use crate::{
        Config, schema,
        storage::{Database, DbResult, Query},
    };
    use p256::ecdsa::{Signature, SigningKey, signature::Signer};
    use rusqlite::{
        Connection, params_from_iter,
        types::{Value as SqlValue, ValueRef},
    };
    use std::cell::{Cell, RefCell};
    pub const NOW: i64 = 1_800_000_000_000;
    pub fn uid(n: u64) -> String {
        format!("00000000-0000-4000-8000-{n:012x}")
    }
    fn error(e: impl std::fmt::Display) -> Error {
        Error::unavailable(e.to_string())
    }
    fn run(connection: &Connection, sql: &str, params: Vec<Value>) -> Result<DbResult> {
        let params: Vec<SqlValue> = params
            .into_iter()
            .map(|v| match v {
                Value::Null => SqlValue::Null,
                Value::Bool(b) => SqlValue::Integer(i64::from(b)),
                Value::String(s) => SqlValue::Text(s),
                Value::Number(n) => n
                    .as_i64()
                    .map(SqlValue::Integer)
                    .unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap())),
                v => SqlValue::Text(v.to_string()),
            })
            .collect();
        let mut statement = connection.prepare(sql).map_err(error)?;
        if statement.column_count() == 0 {
            return Ok(DbResult {
                rows: vec![],
                changes: statement.execute(params_from_iter(params)).map_err(error)? as u64,
            });
        }
        let names: Vec<String> = statement
            .column_names()
            .iter()
            .map(|s| (*s).to_owned())
            .collect();
        let mut cursor = statement.query(params_from_iter(params)).map_err(error)?;
        let mut result = vec![];
        while let Some(row) = cursor.next().map_err(error)? {
            let mut value = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                let v = match row.get_ref(i).map_err(error)? {
                    ValueRef::Null => Value::Null,
                    ValueRef::Integer(v) => json!(v),
                    ValueRef::Real(v) => json!(v),
                    ValueRef::Text(v) => json!(std::str::from_utf8(v).unwrap()),
                    ValueRef::Blob(v) => json!(v),
                };
                value.insert(name.clone(), v);
            }
            result.push(Value::Object(value));
        }
        Ok(DbResult {
            rows: result,
            changes: 0,
        })
    }
    pub struct Db(RefCell<Connection>);
    #[async_trait(?Send)]
    impl Database for Db {
        async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult> {
            run(&self.0.borrow(), sql, params)
        }
        async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
            let mut c = self.0.borrow_mut();
            let tx = c.transaction().map_err(error)?;
            let result = queries
                .into_iter()
                .map(|q| run(&tx, &q.sql, q.params))
                .collect::<Result<Vec<_>>>()?;
            tx.commit().map_err(error)?;
            Ok(result)
        }
    }
    impl Db {
        pub async fn new() -> Self {
            let db = Self(RefCell::new(Connection::open_in_memory().unwrap()));
            schema::initialize(&db).await.unwrap();
            db
        }
    }
    pub struct Identity {
        pub key: SigningKey,
        pub public: String,
        counter: Cell<u64>,
    }
    impl Identity {
        pub fn new(seed: u8) -> Self {
            let key = SigningKey::from_slice(&[seed; 32]).unwrap();
            Self {
                public: hex::encode(key.verifying_key().to_encoded_point(false).as_bytes()),
                key,
                counter: Cell::new(0),
            }
        }
        pub fn sign(&self, text: &str) -> String {
            let signature: Signature = self.key.sign(text.as_bytes());
            hex::encode(signature.to_bytes())
        }
        pub fn proof(&self, action: &str, data: &Value, now: i64) -> RequestProof {
            let n = self.counter.get() + 1;
            self.counter.set(n);
            let mut proof = RequestProof {
                public_key: self.public.clone(),
                timestamp: now,
                nonce: uid(n),
                signature: String::new(),
            };
            proof.signature = self.sign(&protocol::request_text(action, data, &proof));
            proof
        }
        pub async fn call(&self, ctx: &Context<'_>, action: &str, data: Value) -> Result<Value> {
            handle(ctx, action, &data, &self.proof(action, &data, ctx.now)).await
        }
    }
    pub fn context<'a>(db: &'a Db, config: &'a Config) -> Context<'a> {
        Context {
            db,
            objects: None,
            now: NOW,
            config,
            call_configuration: None,
            summary_provider: None,
        }
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::test_support::*;
    use super::*;
    use futures::executor::block_on;
    #[test]
    fn migration_refuses_old_call_and_room_signals_before_writes() {
        block_on(async {
            let db = Db::new().await;
            let config = crate::Config {
                v5_migration: true,
                ..Default::default()
            };
            let ctx = context(&db, &config);
            let a = Identity::new(1);
            let b = Identity::new(2);
            let mut signal = json!({
                "id":uid(100), "callId":uid(101), "sender":a.public, "recipient":b.public,
                "senderSession":uid(102), "targetSession":null, "expiresAt":NOW+10_000,
                "encryptedData":json!({"version":4,"recipient":b.public}).to_string()
            });
            for action in ["call:invite", "call:send", "room:send"] {
                if action != "call:invite" {
                    signal["targetSession"] = json!(uid(103));
                }
                let mut data = json!({"sessionId":uid(102),"signal":signal});
                if action == "room:send" {
                    data["signal"].as_object_mut().unwrap().remove("callId");
                    data["signal"]["roomId"] =
                        json!(format!("group:{}:admin:{}", uid(104), a.public));
                } else {
                    data["noHistory"] = json!(false);
                }
                let error = a.call(&ctx, action, data).await.unwrap_err();
                assert_eq!(error.code.as_deref(), Some("V5_REQUIRED"), "{action}");
            }
        });
    }

    #[test]
    fn signed_calls_arbitrate_devices_signals_and_tombstones() {
        block_on(async {
            let db = Db::new().await;
            let config = crate::Config::default();
            let ctx = context(&db, &config);
            let a = Identity::new(1);
            let b = Identity::new(2);
            let da = uid(100);
            let dbb = uid(101);
            a.call(
                &ctx,
                "call:heartbeat",
                json!({"sessionId":da,"peers":[b.public],"incomingPeers":[b.public]}),
            )
            .await
            .unwrap();
            b.call(
                &ctx,
                "call:heartbeat",
                json!({"sessionId":dbb,"peers":[a.public],"incomingPeers":[a.public]}),
            )
            .await
            .unwrap();
            let signal = json!({"id":uid(200),"callId":uid(201),"sender":a.public,"recipient":b.public,"senderSession":da,"targetSession":null,"expiresAt":NOW+40_000,"encryptedData":"x".repeat(32)});
            let invited = a
                .call(
                    &ctx,
                    "call:invite",
                    json!({"sessionId":da,"signal":signal,"noHistory":false}),
                )
                .await
                .unwrap();
            assert_eq!(invited["session"]["status"], "ringing");
            let opposite = json!({"id":uid(202),"callId":uid(203),"sender":b.public,"recipient":a.public,"senderSession":dbb,"targetSession":null,"expiresAt":NOW+40_000,"encryptedData":"x".repeat(32)});
            assert_eq!(
                b.call(
                    &ctx,
                    "call:invite",
                    json!({"sessionId":dbb,"signal":opposite,"noHistory":false})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            let claimed = b
                .call(
                    &ctx,
                    "call:claim",
                    json!({"sessionId":dbb,"callId":uid(201),"noHistory":true}),
                )
                .await
                .unwrap();
            assert_eq!(claimed["session"]["status"], "active");
            assert_eq!(claimed["session"]["noHistory"], true);
            assert_eq!(
                b.call(
                    &ctx,
                    "call:claim",
                    json!({"sessionId":uid(102),"callId":uid(201),"noHistory":false})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            let s = json!({"id":uid(204),"callId":uid(201),"sender":a.public,"recipient":b.public,"senderSession":da,"targetSession":dbb,"expiresAt":NOW+30_000,"encryptedData":"y".repeat(32)});
            a.call(
                &ctx,
                "call:send",
                json!({"sessionId":da,"signal":s,"noHistory":false}),
            )
            .await
            .unwrap();
            let feed = b
                .call(&ctx, "call:poll", json!({"sessionId":dbb,"after":0}))
                .await
                .unwrap();
            assert_eq!(feed["signals"].as_array().unwrap().len(), 1);
            assert_eq!(feed["signals"][0]["id"], uid(204));
            let mut wrong = s.clone();
            wrong["id"] = json!(uid(205));
            wrong["senderSession"] = json!(uid(103));
            assert_eq!(
                a.call(
                    &ctx,
                    "call:send",
                    json!({"sessionId":uid(103),"signal":wrong,"noHistory":false})
                )
                .await
                .unwrap_err()
                .status,
                409
            );
            let ended = a
                .call(
                    &ctx,
                    "call:finish",
                    json!({"sessionId":da,"callId":uid(201),"reason":"ended","noHistory":false}),
                )
                .await
                .unwrap();
            assert_eq!(ended["session"]["status"], "ended");
            let feed = b
                .call(&ctx, "call:poll", json!({"sessionId":dbb,"after":0}))
                .await
                .unwrap();
            assert!(feed["signals"].as_array().unwrap().is_empty());
            assert_eq!(feed["sessions"][0]["status"], "ended");
        });
    }
    #[test]
    fn replay_and_retirement_are_rejected_before_mutation() {
        block_on(async {
            let db = Db::new().await;
            let config = crate::Config::default();
            let ctx = context(&db, &config);
            let a = Identity::new(1);
            let data = json!({"sessionId":uid(100)});
            let proof = a.proof("call:socket", &data, NOW);
            handle(&ctx, "call:socket", &data, &proof).await.unwrap();
            assert_eq!(
                handle(&ctx, "call:socket", &data, &proof)
                    .await
                    .unwrap_err()
                    .status,
                409
            );
            execute(
                ctx.db,
                "INSERT INTO RetiredIdentity(publicKey,retiredAt) VALUES(?,?)",
                vec![json!(a.public), json!(NOW)],
            )
            .await
            .unwrap();
            assert_eq!(
                a.call(&ctx, "call:socket", data).await.unwrap_err().status,
                403
            );
        });
    }
}
