//! Stable v2 messaging actions. Message bodies remain opaque to this relay.
use crate::{
    Context, Error, Result, auth, payloads,
    protocol::{
        self, AUTH_WINDOW_MS, EVENT_FEED_PAGE_SIZE, MAX_EVENT_PACKET_LENGTH,
        MAX_EVENT_SENDS_PER_MINUTE, MAX_PACKET_LENGTH, MAX_RETAINED_EVENT_BYTES,
        MAX_RETAINED_EVENT_COUNT, MAX_SIGNAL_PACKET_LENGTH, MESSAGE_PAGE_SIZE, RequestProof, SUITE,
        n, s,
    },
    retention,
    storage::{execute, first, rows},
};
use serde_json::{Value, json};
const INVALID_REQUEST: &str = "Invalid messaging request. Reload Serotine and try again.";
fn packet(value: &Value, limit: usize) -> bool {
    value.as_str().is_some_and(|s| {
        let n = s.encode_utf16().count();
        n >= 32 && n <= limit
    })
}
fn cursor(value: &Value, legacy: bool) -> bool {
    protocol::exact(
        value,
        if legacy {
            &["createdAt", "id", "senderPubKey"]
        } else {
            &["createdAt", "id"]
        },
        &[],
    ) && protocol::integer(&value["createdAt"]).is_some_and(|n| n >= 0)
        && protocol::id(s(value, "id"))
        && (!legacy || protocol::public_key(s(value, "senderPubKey")))
}
fn validate(action: &str, data: &Value, proof: &RequestProof) -> Result<()> {
    let valid = match action {
        "keys:publish" => {
            protocol::exact(data, &["address", "kem", "verification", "binding"], &[])
                && s(data, "address") == proof.public_key
        }
        "keys:read" => {
            protocol::exact(data, &["address"], &[]) && protocol::public_key(s(data, "address"))
        }
        "identity:retire" => protocol::exact(data, &[], &[]),
        "event:send" => {
            protocol::exact(
                data,
                &["id", "recipientPubKey", "encryptedData"],
                &["retention"],
            ) && protocol::id(s(data, "id"))
                && protocol::public_key(s(data, "recipientPubKey"))
                && packet(&data["encryptedData"], MAX_EVENT_PACKET_LENGTH)
        }
        "message:send" => {
            protocol::exact(data, &["id", "recipientPubKey", "encryptedData"], &[])
                && protocol::id(s(data, "id"))
                && protocol::public_key(s(data, "recipientPubKey"))
                && packet(&data["encryptedData"], MAX_PACKET_LENGTH)
        }
        "event:sync" => {
            protocol::exact(data, &[], &["after", "retentionScopes"])
                && data
                    .get("after")
                    .is_none_or(|v| protocol::integer(v).is_some_and(|n| n >= 0))
                && data
                    .get("retentionScopes")
                    .is_none_or(protocol::valid_retention_scopes)
        }
        "message:inbox" => {
            protocol::exact(data, &[], &["after"])
                && data.get("after").is_none_or(|v| cursor(v, true))
        }
        "message:list" => {
            protocol::exact(data, &["senderPubKey"], &["after"])
                && protocol::public_key(s(data, "senderPubKey"))
                && data.get("after").is_none_or(|v| cursor(v, false))
        }
        "message:ack" => {
            protocol::exact(data, &["id", "senderPubKey"], &[])
                && protocol::id(s(data, "id"))
                && protocol::public_key(s(data, "senderPubKey"))
        }
        "signal:send" => {
            protocol::exact(data, &["recipientPubKey", "encryptedData"], &[])
                && protocol::public_key(s(data, "recipientPubKey"))
                && packet(&data["encryptedData"], MAX_SIGNAL_PACKET_LENGTH)
        }
        "signal:read" => {
            protocol::exact(data, &["senderPubKey"], &[])
                && protocol::public_key(s(data, "senderPubKey"))
        }
        _ => false,
    };
    if valid {
        Ok(())
    } else {
        Err(Error::bad(INVALID_REQUEST))
    }
}
fn packet_bytes(data: &Value, limit: usize, event: bool) -> Result<usize> {
    let bytes = s(data, "encryptedData").len();
    if bytes > limit {
        return Err(Error::bad(if event {
            "Invalid encrypted event."
        } else {
            "Invalid encrypted packet."
        }));
    }
    Ok(bytes)
}
async fn active_participants(ctx: &Context<'_>, sender: &str, recipient: &str) -> Result<()> {
    auth::require_active(ctx, sender, false).await?;
    auth::require_active(ctx, recipient, true).await
}
async fn packet_version(ctx: &Context<'_>, sender: &str, data: &Value) -> Result<[Value; 2]> {
    if crate::v5::check_packet(ctx, sender, data).await? {
        let p: Value = serde_json::from_str(s(data, "encryptedData"))
            .map_err(|_| Error::bad(INVALID_REQUEST))?;
        return Ok([p["localHead"].clone(), p["peerHead"].clone()]);
    }
    if let Ok(packet) = serde_json::from_str::<Value>(s(data, "encryptedData"))
        && packet["version"] == 4
        && s(&packet, "suite") == SUITE
        && s(&packet["sender"], "address") == sender
        && s(&packet, "recipient") == s(data, "recipientPubKey")
    {
        return Ok([json!(""), json!("")]);
    }
    if first(
        ctx.db,
        "SELECT 1 FROM PeerEncryptionKey WHERE address IN (?, ?) LIMIT 1",
        vec![json!(sender), data["recipientPubKey"].clone()],
    )
    .await?
    .is_some()
    {
        return Err(Error::bad(
            "This address requires post-quantum encryption. Update Serotine on both devices and retry.",
        ));
    }
    Ok([json!(""), json!("")])
}
pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    validate(action, data, proof)?;
    // Preserve the existing HTTP-200 shape for signed action failures.
    Ok(match dispatch(ctx, action, data, proof).await {
        Ok(value) => value,
        Err(error) => {
            if error.status >= 500 {
                json!({"success":false,"error":"The relay is temporarily unavailable. Sends are not confirmed. Keep saved messages and retry when the connection returns."})
            } else {
                error.body()
            }
        }
    })
}
async fn dispatch(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    match action {
        "keys:publish" => {
            if !protocol::verify_bundle(data, &proof.public_key) {
                return Err(Error::bad("Invalid post-quantum key binding."));
            }
            auth::authorize(ctx, action, data, proof).await?;
            auth::limit_writes(ctx, proof, action, 30).await?;
            execute(ctx.db,"INSERT OR IGNORE INTO PeerEncryptionKey(address, kem, verification, binding) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)",
                vec![json!(proof.public_key),data["kem"].clone(),data["verification"].clone(),data["binding"].clone(),json!(proof.public_key)]).await?;
            auth::require_active(ctx, &proof.public_key, false).await?;
            let row = first(
                ctx.db,
                "SELECT kem, verification FROM PeerEncryptionKey WHERE address = ?",
                vec![json!(proof.public_key)],
            )
            .await?;
            if row.as_ref().is_none_or(|r| {
                r["kem"] != data["kem"] || r["verification"] != data["verification"]
            }) {
                return Err(Error::bad(
                    "This address already has different post-quantum keys. Restore a fresh backup from the device that upgraded first.",
                ));
            }
            Ok(json!({"success":true}))
        }
        "keys:read" => {
            auth::authorize(ctx, action, data, proof).await?;
            auth::require_active(ctx, s(data, "address"), true).await?;
            auth::limit_writes(ctx, proof, action, 500).await?;
            let bundle=first(ctx.db,"SELECT address, kem, verification, binding FROM PeerEncryptionKey WHERE address = ?",vec![data["address"].clone()]).await?;
            Ok(json!({"success":true,"bundle":bundle}))
        }
        "identity:retire" => {
            auth::authorize(ctx, action, data, proof).await?;
            execute(
                ctx.db,
                "INSERT OR IGNORE INTO RetiredIdentity(publicKey, retiredAt) VALUES (?, ?)",
                vec![json!(proof.public_key), json!(ctx.now)],
            )
            .await?;
            Ok(json!({"success":true}))
        }
        "message:send" => send_message(ctx, data, proof).await,
        "event:send" => send_event(ctx, data, proof).await,
        "message:list" | "message:inbox" => inbox(ctx, action, data, proof).await,
        "event:sync" => event_feed(ctx, data, proof).await,
        "message:ack" => {
            auth::authorize(ctx, action, data, proof).await?;
            let changed=execute(ctx.db,"DELETE FROM RelayMessage WHERE id = ? AND senderPubKey = ? AND recipientPubKey = ? AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)",vec![data["id"].clone(),data["senderPubKey"].clone(),json!(proof.public_key),json!(proof.public_key)]).await?;
            if changed == 0 {
                auth::require_active(ctx, &proof.public_key, false).await?;
            }
            Ok(json!({"success":true}))
        }
        "signal:send" => {
            packet_bytes(data, MAX_SIGNAL_PACKET_LENGTH, false)?;
            auth::authorize(ctx, action, data, proof).await?;
            auth::require_active(ctx, s(data, "recipientPubKey"), true).await?;
            auth::limit_writes(ctx, proof, action, 20).await?;
            execute(
                ctx.db,
                "DELETE FROM RelaySignal WHERE expiresAt <= ?",
                vec![json!(ctx.now)],
            )
            .await?;
            packet_version(ctx, &proof.public_key, data).await?;
            let changed=execute(ctx.db,"INSERT INTO RelaySignal (senderPubKey, recipientPubKey, encryptedData, expiresAt) SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?)) ON CONFLICT(senderPubKey, recipientPubKey) DO UPDATE SET encryptedData = excluded.encryptedData, expiresAt = excluded.expiresAt",
                vec![json!(proof.public_key),data["recipientPubKey"].clone(),data["encryptedData"].clone(),json!(ctx.now+AUTH_WINDOW_MS),json!(proof.public_key),data["recipientPubKey"].clone()]).await?;
            if changed != 1 {
                active_participants(ctx, &proof.public_key, s(data, "recipientPubKey")).await?;
            }
            Ok(json!({"success":true}))
        }
        "signal:read" => {
            auth::authorize(ctx, action, data, proof).await?;
            let signal=first(ctx.db,"SELECT encryptedData FROM RelaySignal WHERE senderPubKey = ? AND recipientPubKey = ? AND expiresAt > ? AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?)",vec![data["senderPubKey"].clone(),json!(proof.public_key),json!(ctx.now),json!(proof.public_key)]).await?;
            if signal.is_none() {
                auth::require_active(ctx, &proof.public_key, false).await?;
            }
            Ok(json!({"success":true,"signal":signal}))
        }
        _ => Err(Error::bad(INVALID_REQUEST)),
    }
}
async fn send_message(ctx: &Context<'_>, data: &Value, proof: &RequestProof) -> Result<Value> {
    let bytes = packet_bytes(data, MAX_PACKET_LENGTH, false)?;
    if s(data, "recipientPubKey") == proof.public_key {
        return Err(Error::bad("Invalid message."));
    }
    auth::authorize(ctx, "message:send", data, proof).await?;
    auth::require_active(ctx, s(data, "recipientPubKey"), true).await?;
    auth::limit_writes(ctx, proof, "message:send", 60).await?;
    execute(
        ctx.db,
        "DELETE FROM RelayMessage WHERE expiresAt <= ?",
        vec![json!(ctx.now)],
    )
    .await?;
    let key = vec![
        data["recipientPubKey"].clone(),
        json!(proof.public_key),
        data["id"].clone(),
    ];
    let query =
        "SELECT id FROM RelayMessage WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?";
    if first(ctx.db, query, key.clone()).await?.is_some() {
        return Ok(json!({"success":true}));
    }
    let [local_head, peer_head] = packet_version(ctx, &proof.public_key, data).await?;
    let stored = payloads::store(ctx, s(data, "encryptedData"), None).await?;
    let changed=execute(ctx.db,&format!("INSERT INTO RelayMessage (id, senderPubKey, recipientPubKey, encryptedData, createdAt, expiresAt) SELECT ?, ?, ?, ?, ?, ? FROM (SELECT COUNT(*) AS count, COALESCE(SUM({}), 0) AS bytes FROM RelayMessage WHERE senderPubKey = ?) AS pending WHERE pending.count < 500 AND pending.bytes + ? <= ? AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?))
        AND COALESCE((SELECT head FROM V5Change WHERE owner=?2 ORDER BY revision DESC LIMIT 1),'')=?
        AND COALESCE((SELECT head FROM V5Change WHERE owner=?3 ORDER BY revision DESC LIMIT 1),'')=?
        ON CONFLICT(recipientPubKey, senderPubKey, id) DO NOTHING",payloads::PAYLOAD_BYTES_SQL),
        vec![data["id"].clone(),json!(proof.public_key),data["recipientPubKey"].clone(),json!(stored),json!(ctx.now),json!(ctx.now+7*86_400_000),json!(proof.public_key),json!(bytes),json!(20*1024*1024),json!(proof.public_key),data["recipientPubKey"].clone(),local_head,peer_head]).await?;
    if changed != 1 {
        active_participants(ctx, &proof.public_key, s(data, "recipientPubKey")).await?;
        if first(ctx.db, query, key).await?.is_none() {
            packet_version(ctx, &proof.public_key, data).await?;
            return Err(Error::bad(
                "Your pending message or file storage limit is reached. Wait for your contacts to collect messages, then retry.",
            ));
        }
    }
    Ok(json!({"success":true}))
}
async fn send_event(ctx: &Context<'_>, data: &Value, proof: &RequestProof) -> Result<Value> {
    let bytes = packet_bytes(data, MAX_EVENT_PACKET_LENGTH, true)?;
    auth::authorize(ctx, "event:send", data, proof).await?;
    auth::require_active(ctx, s(data, "recipientPubKey"), true).await?;
    auth::limit_writes(ctx, proof, "event:send", MAX_EVENT_SENDS_PER_MINUTE).await?;
    let descriptor = data
        .get("retention")
        .filter(|v| !v.is_null() && **v != false);
    let scope = if let Some(descriptor) = descriptor {
        let scope = retention::register(
            ctx,
            descriptor,
            &proof.public_key,
            Some(s(data, "recipientPubKey")),
        )
        .await?;
        retention::assert_open(ctx, &scope, n(descriptor, "timestamp")).await?;
        Some(scope)
    } else {
        let pair = protocol::retention_scope_id(&protocol::direct_retention(
            s(data, "recipientPubKey"),
            &proof.public_key,
            ctx.now,
        ));
        if first(
            ctx.db,
            "SELECT 1 FROM RetentionScope WHERE scopeId = ? AND (closedAt > 0 OR boundaryAt > 0)",
            vec![json!(pair)],
        )
        .await?
        .is_some()
        {
            return Err(Error::new(
                409,
                "This relationship changed. Update Serotine and accept the contact again.",
            ));
        }
        None
    };
    execute(
        ctx.db,
        "DELETE FROM RelayEvent WHERE expiresAt <= ?",
        vec![json!(ctx.now)],
    )
    .await?;
    let key = vec![
        data["recipientPubKey"].clone(),
        json!(proof.public_key),
        data["id"].clone(),
    ];
    let query =
        "SELECT id FROM RelayEvent WHERE recipientPubKey = ? AND senderPubKey = ? AND id = ?";
    if first(ctx.db, query, key.clone()).await?.is_some() {
        return Ok(json!({"success":true}));
    }
    let [local_head, peer_head] = packet_version(ctx, &proof.public_key, data).await?;
    let stored = payloads::store(
        ctx,
        s(data, "encryptedData"),
        scope
            .as_deref()
            .map(|id| (id, descriptor.map(|d| n(d, "timestamp")).unwrap_or(0))),
    )
    .await?;
    let changed=execute(ctx.db,"INSERT INTO RelayEvent (id, senderPubKey, recipientPubKey, encryptedData, payloadBytes, createdAt, expiresAt, retentionScope, retentionTimestamp) SELECT ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE COALESCE((SELECT eventCount FROM RelayEventUsage WHERE senderPubKey = ?), 0) < ? AND COALESCE((SELECT payloadBytes FROM RelayEventUsage WHERE senderPubKey = ?), 0) + ? <= ? AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?, ?))
        AND COALESCE((SELECT head FROM V5Change WHERE owner=?2 ORDER BY revision DESC LIMIT 1),'')=?
        AND COALESCE((SELECT head FROM V5Change WHERE owner=?3 ORDER BY revision DESC LIMIT 1),'')=?
        ON CONFLICT(recipientPubKey, senderPubKey, id) DO NOTHING",
        vec![data["id"].clone(),json!(proof.public_key),data["recipientPubKey"].clone(),json!(stored),json!(bytes),json!(ctx.now),json!(ctx.now+7*86_400_000),json!(scope),descriptor.map(|d|d["timestamp"].clone()).unwrap_or(Value::Null),json!(proof.public_key),json!(MAX_RETAINED_EVENT_COUNT),json!(proof.public_key),json!(bytes),json!(MAX_RETAINED_EVENT_BYTES),json!(proof.public_key),data["recipientPubKey"].clone(),local_head,peer_head]).await?;
    if changed == 0 {
        active_participants(ctx, &proof.public_key, s(data, "recipientPubKey")).await?;
        if first(ctx.db, query, key).await?.is_none() {
            packet_version(ctx, &proof.public_key, data).await?;
            return Err(Error::bad(
                "Your seven-day relay storage is full. Wait for older messages to expire before sending more files.",
            ));
        }
    }
    Ok(json!({"success":true}))
}
async fn inbox(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    auth::authorize(ctx, action, data, proof).await?;
    let all = action == "message:inbox";
    let after = data.get("after");
    let mut params = vec![json!(proof.public_key)];
    if !all {
        params.push(data["senderPubKey"].clone());
    }
    params.extend([json!(ctx.now), json!(proof.public_key)]);
    if let Some(a) = after {
        params.extend([
            a["createdAt"].clone(),
            a["createdAt"].clone(),
            a["id"].clone(),
        ]);
        if all {
            params.extend([
                a["createdAt"].clone(),
                a["id"].clone(),
                a["senderPubKey"].clone(),
            ]);
        }
    }
    params.push(json!(MESSAGE_PAGE_SIZE));
    let after_sql = if after.is_none() {
        ""
    } else if all {
        "AND (createdAt > ? OR (createdAt = ? AND id > ?) OR (createdAt = ? AND id = ? AND senderPubKey > ?))"
    } else {
        "AND (createdAt > ? OR (createdAt = ? AND id > ?))"
    };
    let records=rows(ctx.db,&format!("SELECT id, senderPubKey, recipientPubKey, encryptedData, createdAt FROM RelayMessage WHERE recipientPubKey = ? {} AND expiresAt > ? AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?) {} ORDER BY createdAt ASC, id ASC{} LIMIT ?",if all{""}else{"AND senderPubKey = ?"},after_sql,if all{", senderPubKey ASC"}else{""}),params).await?;
    if records.is_empty() {
        auth::require_active(ctx, &proof.public_key, false).await?;
    }
    let next = if records.len() == MESSAGE_PAGE_SIZE {
        let last = records.last().expect("nonempty message page");
        let mut value = json!({"createdAt":last["createdAt"],"id":last["id"]});
        if all {
            value["senderPubKey"] = last["senderPubKey"].clone();
        }
        value
    } else {
        Value::Null
    };
    let messages = payloads::hydrate(ctx, records).await?;
    Ok(json!({"success":true,"messages":messages,"nextCursor":next}))
}
async fn event_feed(ctx: &Context<'_>, data: &Value, proof: &RequestProof) -> Result<Value> {
    auth::authorize(ctx, "event:sync", data, proof).await?;
    let after = n(data, "after");
    let records=rows(ctx.db,&format!("SELECT sequence, id, senderPubKey, recipientPubKey, encryptedData, createdAt FROM RelayEvent WHERE (recipientPubKey = ? OR senderPubKey = ?) AND sequence > ? AND expiresAt > ? AND (retentionScope IS NULL OR NOT EXISTS(SELECT 1 FROM RetentionScope s WHERE s.scopeId = RelayEvent.retentionScope AND (s.closedAt > 0 OR RelayEvent.retentionTimestamp <= s.boundaryAt OR (s.kind = 'group' AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0))))) AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey = ?) ORDER BY sequence ASC LIMIT {}",EVENT_FEED_PAGE_SIZE+1),
        vec![json!(proof.public_key),json!(proof.public_key),json!(after),json!(ctx.now),json!(proof.public_key)]).await?;
    if records.is_empty() {
        auth::require_active(ctx, &proof.public_key, false).await?;
    }
    let more = records.len() > EVENT_FEED_PAGE_SIZE;
    let messages = payloads::hydrate(
        ctx,
        records.into_iter().take(EVENT_FEED_PAGE_SIZE).collect(),
    )
    .await?;
    let next = messages.last().map(|r| n(r, "sequence")).unwrap_or(after);
    let mut result = json!({"success":true,"messages":messages,"nextCursor":next,"hasMore":more});
    if let Some(scopes) = data
        .get("retentionScopes")
        .and_then(Value::as_array)
        .filter(|v| !v.is_empty())
    {
        let placeholders = retention::placeholders(scopes.len());
        let closed=rows(ctx.db,&format!("SELECT scopeId FROM RetentionScope s WHERE scopeId IN ({placeholders}) AND kind IN ('group','community') AND (closedAt > 0 OR (kind = 'group' AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0)))"),scopes.clone()).await?;
        let relationships=rows(ctx.db,&format!("SELECT scopeId, owner, peer, MAX(closedAt,boundaryAt) AS boundaryAt FROM RetentionScope WHERE scopeId IN ({placeholders}) AND kind = 'direct' AND (closedAt > 0 OR boundaryAt > 0)"),scopes.clone()).await?;
        result["closedScopes"] = json!(
            closed
                .into_iter()
                .map(|r| r["scopeId"].clone())
                .collect::<Vec<_>>()
        );
        result["relationshipBoundaries"] = json!(
            relationships
                .into_iter()
                .filter(|r| s(r, "owner") == proof.public_key || s(r, "peer") == proof.public_key)
                .map(|r| json!({"scopeId":r["scopeId"],"boundaryAt":r["boundaryAt"]}))
                .collect::<Vec<_>>()
        );
    }
    Ok(result)
}
