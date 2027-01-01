//! Permanent conversation terminal markers and bounded physical reclamation.
use crate::{
    Context, Error, Result, auth,
    protocol::{self, AUTH_WINDOW_MS, RequestProof, n, s},
    storage::{execute, first, rows},
};
use serde_json::{Value, json};

pub async fn register(
    ctx: &Context<'_>,
    descriptor: &Value,
    sender: &str,
    recipient: Option<&str>,
) -> Result<String> {
    if !protocol::valid_retention_descriptor(descriptor, ctx.now) {
        return Err(Error::bad("Invalid conversation retention details."));
    }
    let direct = s(descriptor, "kind") == "direct";
    if direct
        && (![s(descriptor, "first"), s(descriptor, "second")].contains(&sender)
            || recipient
                .is_some_and(|r| ![s(descriptor, "first"), s(descriptor, "second")].contains(&r)))
    {
        return Err(Error::new(403, "Invalid direct conversation scope."));
    }
    let scope_id = protocol::retention_scope_id(descriptor);
    let empty = Vec::new();
    let transfers = if s(descriptor, "kind") == "community" {
        descriptor["transfers"].as_array().unwrap_or(&empty)
    } else {
        &empty
    };
    let owner = if direct {
        s(descriptor, "first")
    } else {
        transfers
            .last()
            .map(|v| s(v, "to"))
            .unwrap_or(s(descriptor, "founder"))
    };
    let checkpoint = transfers.last().map(|v| s(v, "signature")).unwrap_or("");
    let version = transfers.len() as i64;
    execute(ctx.db,"INSERT OR IGNORE INTO RetentionScope(scopeId, kind, owner, peer, namespaceKey, authorityVersion, authorityProof) VALUES (?, ?, ?, ?, ?, ?, ?)",
        vec![json!(scope_id),descriptor["kind"].clone(),json!(owner),if direct {descriptor["second"].clone()} else {Value::Null},
            if direct {Value::Null} else {descriptor["key"].clone()},json!(version),json!(checkpoint)]).await?;
    let prior = first(
        ctx.db,
        "SELECT * FROM RetentionScope WHERE scopeId = ?",
        vec![json!(scope_id)],
    )
    .await?
    .ok_or_else(|| Error::unavailable("Conversation retention is unavailable."))?;
    let prior_version = n(&prior, "authorityVersion");
    if prior_version > version
        || (prior_version == version && s(&prior, "authorityProof") != checkpoint)
        || (prior_version > 0
            && transfers
                .get((prior_version - 1) as usize)
                .map(|v| s(v, "signature"))
                != Some(s(&prior, "authorityProof")))
    {
        return Err(Error::new(409, "This community ownership proof is stale."));
    }
    if version > prior_version {
        execute(ctx.db,"UPDATE RetentionScope SET owner = ?, authorityVersion = ?, authorityProof = ? WHERE scopeId = ? AND authorityVersion = ? AND closedAt = 0",
            vec![json!(owner),json!(version),json!(checkpoint),json!(scope_id),json!(prior_version)]).await?;
    }
    Ok(scope_id)
}
pub use register as register_retention;
pub async fn assert_open(ctx: &Context<'_>, scope_id: &str, timestamp: i64) -> Result<()> {
    execute(ctx.db,"UPDATE RetentionScope SET closedAt = (SELECT g.terminalAt FROM GroupAuthority g WHERE g.groupId = 'group:' || RetentionScope.namespaceKey AND g.admin = RetentionScope.owner) WHERE scopeId = ? AND kind = 'group' AND closedAt = 0 AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || RetentionScope.namespaceKey AND g.admin = RetentionScope.owner AND g.terminalAt > 0)",vec![json!(scope_id)]).await?;
    let row = first(
        ctx.db,
        "SELECT closedAt, boundaryAt FROM RetentionScope WHERE scopeId = ?",
        vec![json!(scope_id)],
    )
    .await?;
    if row
        .as_ref()
        .is_none_or(|r| n(r, "closedAt") != 0 || timestamp <= n(r, "boundaryAt"))
    {
        return Err(Error::new(
            409,
            "Server retention for this conversation ended. Both contacts must accept the relationship again before sending new relay messages.",
        ));
    }
    Ok(())
}
pub use assert_open as assert_retention_open;
pub async fn close(ctx: &Context<'_>, scope_id: &str, expected_owner: Option<&str>) -> Result<()> {
    let mut params = vec![json!(ctx.now), json!(scope_id)];
    if let Some(owner) = expected_owner {
        params.push(json!(owner));
    }
    let changed=execute(ctx.db,&format!("UPDATE RetentionScope SET closedAt = CASE WHEN closedAt = 0 THEN ? ELSE closedAt END, firstAccepted = 0, secondAccepted = 0 WHERE scopeId = ? {}",if expected_owner.is_some(){"AND owner = ?"}else{""}),params).await?;
    if changed == 0 {
        return Err(Error::new(
            409,
            "Conversation authority changed. Refresh and retry.",
        ));
    }
    Ok(())
}
pub async fn purge(ctx: &Context<'_>, scope_id: &str) -> Result<Value> {
    let row = first(
        ctx.db,
        "SELECT closedAt, boundaryAt FROM RetentionScope WHERE scopeId = ?",
        vec![json!(scope_id)],
    )
    .await?;
    if row
        .as_ref()
        .is_none_or(|r| n(r, "closedAt") == 0 && n(r, "boundaryAt") == 0)
    {
        return Err(Error::bad(
            "The conversation must be closed before purging.",
        ));
    }
    let removed=rows(ctx.db,"DELETE FROM RelayEvent WHERE sequence IN (SELECT e.sequence FROM RelayEvent e JOIN RetentionScope s ON s.scopeId = e.retentionScope WHERE e.retentionScope = ? AND (s.closedAt > 0 OR e.retentionTimestamp <= s.boundaryAt) LIMIT 256) RETURNING sequence",vec![json!(scope_id)]).await?;
    let objects=rows(ctx.db,"SELECT o.objectKey FROM RetentionObject o JOIN RetentionScope s ON s.scopeId = o.scopeId WHERE o.scopeId = ? AND o.cleanupAt <= ? AND (s.closedAt > 0 OR o.eventTimestamp <= s.boundaryAt) LIMIT 256",vec![json!(scope_id),json!(ctx.now)]).await?;
    if let Some(files) = ctx.objects {
        if !objects.is_empty() {
            files
                .delete(
                    objects
                        .iter()
                        .map(|r| s(r, "objectKey").to_owned())
                        .collect(),
                )
                .await?;
            defer_objects(ctx, &objects).await?;
        }
        crate::files::purge_scope_attachments(ctx, scope_id).await?;
    }
    let mut pending=first(ctx.db,"SELECT 1 FROM RelayEvent e JOIN RetentionScope s ON s.scopeId = e.retentionScope WHERE e.retentionScope = ? AND (s.closedAt > 0 OR e.retentionTimestamp <= s.boundaryAt) LIMIT 1",vec![json!(scope_id)]).await?.is_some()
        || first(ctx.db,"SELECT 1 FROM RetentionObject o JOIN RetentionScope s ON s.scopeId = o.scopeId WHERE o.scopeId = ? AND o.cleanupAt = 0 AND (s.closedAt > 0 OR o.eventTimestamp <= s.boundaryAt) LIMIT 1",vec![json!(scope_id)]).await?.is_some();
    if ctx.objects.is_some() && first(ctx.db,"SELECT 1 FROM FileDelivery d JOIN RetentionScope s ON s.scopeId = d.scopeId WHERE d.scopeId = ? AND (s.closedAt > 0 OR d.sentAt <= s.boundaryAt) LIMIT 1",vec![json!(scope_id)]).await?.is_some() {pending=true;}
    Ok(json!({"removed":removed.len(),"pending":pending}))
}
pub async fn maintain(ctx: &Context<'_>) -> Result<()> {
    let files = ctx
        .objects
        .ok_or_else(|| Error::unavailable("Encrypted object storage is unavailable."))?;
    execute(ctx.db,"UPDATE RetentionScope SET closedAt = (SELECT g.terminalAt FROM GroupAuthority g WHERE g.groupId = 'group:' || RetentionScope.namespaceKey AND g.admin = RetentionScope.owner) WHERE scopeId IN (SELECT s.scopeId FROM RetentionScope s JOIN GroupAuthority g ON g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner WHERE s.kind = 'group' AND s.closedAt = 0 AND g.terminalAt > 0 LIMIT 128)",vec![]).await?;
    execute(ctx.db,"DELETE FROM RelayEvent WHERE sequence IN (SELECT e.sequence FROM RelayEvent e JOIN RetentionScope s ON s.scopeId = e.retentionScope WHERE s.closedAt > 0 OR e.retentionTimestamp <= s.boundaryAt LIMIT 256)",vec![]).await?;
    let objects=rows(ctx.db,"SELECT o.objectKey, o.expiresAt FROM RetentionObject o JOIN RetentionScope s ON s.scopeId = o.scopeId WHERE o.cleanupAt <= ? AND (o.expiresAt <= ? OR s.closedAt > 0 OR o.eventTimestamp <= s.boundaryAt) LIMIT 256",vec![json!(ctx.now),json!(ctx.now)]).await?;
    if !objects.is_empty() {
        files
            .delete(
                objects
                    .iter()
                    .map(|r| s(r, "objectKey").to_owned())
                    .collect(),
            )
            .await?;
        let (completed, retry): (Vec<_>, Vec<_>) = objects
            .into_iter()
            .partition(|r| n(r, "expiresAt") <= ctx.now);
        if !completed.is_empty() {
            execute(
                ctx.db,
                "DELETE FROM RetentionObject WHERE objectKey IN (SELECT value FROM json_each(?))",
                vec![object_key_list(&completed)],
            )
            .await?;
        }
        if !retry.is_empty() {
            defer_objects(ctx, &retry).await?;
        }
    }
    let scopes=rows(ctx.db,"SELECT DISTINCT d.scopeId FROM FileDelivery d JOIN RetentionScope s ON s.scopeId = d.scopeId WHERE s.closedAt > 0 OR d.sentAt <= s.boundaryAt LIMIT 4",vec![]).await?;
    for scope in scopes {
        crate::files::purge_scope_attachments(ctx, s(&scope, "scopeId")).await?;
    }
    Ok(())
}
// D1 permits only 100 bound parameters per statement. Keep the 256-key
// R2 batch intact, but bind its exact key set as one JSON string.
fn object_key_list(objects: &[Value]) -> Value {
    let keys: Vec<_> = objects.iter().map(|r| s(r, "objectKey")).collect();
    Value::String(json!(keys).to_string())
}

async fn defer_objects(ctx: &Context<'_>, objects: &[Value]) -> Result<()> {
    execute(
        ctx.db,
        "UPDATE RetentionObject SET cleanupAt = CASE WHEN cleanupAt = 0 THEN ? ELSE ? END WHERE objectKey IN (SELECT value FROM json_each(?))",
        vec![
            json!(ctx.now + 5 * 60_000),
            json!(ctx.now + 86_400_000),
            object_key_list(objects),
        ],
    )
    .await?;
    Ok(())
}

pub fn placeholders(count: usize) -> String {
    std::iter::repeat_n("?", count)
        .collect::<Vec<_>>()
        .join(",")
}
pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    if !["retention:close", "retention:accept"].contains(&action)
        || !protocol::exact(data, &["scope"], &[])
        || !protocol::valid_retention_descriptor(&data["scope"], ctx.now)
    {
        return Err(Error::bad("Invalid retention request."));
    }
    auth::verify_request(action, data, proof, ctx.now)?;
    if first(
        ctx.db,
        "SELECT 1 FROM RetiredIdentity WHERE publicKey = ?",
        vec![json!(proof.public_key)],
    )
    .await?
    .is_some()
    {
        return Err(Error::new(403, "This identity has been retired."));
    }
    let changed=execute(ctx.db,"INSERT OR IGNORE INTO RequestNonce(publicKey, nonce, action, expiresAt) VALUES (?, ?, ?, ?)",
        vec![json!(proof.public_key),json!(proof.nonce),json!(action),json!(ctx.now.max(proof.timestamp)+AUTH_WINDOW_MS)]).await?;
    if changed != 1 {
        return Err(Error::new(
            409,
            "This request was already used. Retry the action.",
        ));
    }
    let count=first(ctx.db,"SELECT COUNT(*) AS count FROM RequestNonce WHERE publicKey = ? AND action = ? AND expiresAt > ?",vec![json!(proof.public_key),json!(action),json!(ctx.now)]).await?;
    if count.as_ref().map(|r| n(r, "count")).unwrap_or(0) > 20 {
        return Err(Error::new(
            429,
            "Too many retention requests. Retry in a minute.",
        ));
    }
    let descriptor = &data["scope"];
    let scope_id = register(ctx, descriptor, &proof.public_key, None).await?;
    let scope = first(
        ctx.db,
        "SELECT * FROM RetentionScope WHERE scopeId = ?",
        vec![json!(scope_id)],
    )
    .await?
    .ok_or_else(|| Error::unavailable("Conversation retention is unavailable."))?;
    let direct = s(descriptor, "kind") == "direct";
    if !direct && s(&scope, "owner") != proof.public_key {
        return Err(Error::new(
            403,
            "Only the current owner may terminate this space.",
        ));
    }
    if action == "retention:accept" {
        if !direct {
            return Err(Error::bad("Only direct relationships can be reopened."));
        }
        if n(&scope, "closedAt") != 0 {
            let column = if s(&scope, "owner") == proof.public_key {
                "firstAccepted"
            } else {
                "secondAccepted"
            };
            execute(
                ctx.db,
                &format!(
                    "UPDATE RetentionScope SET {column} = ? WHERE scopeId = ? AND closedAt = ?"
                ),
                vec![json!(ctx.now), json!(scope_id), scope["closedAt"].clone()],
            )
            .await?;
            execute(ctx.db,"UPDATE RetentionScope SET closedAt = 0, boundaryAt = ?, firstAccepted = 0, secondAccepted = 0 WHERE scopeId = ? AND closedAt > 0 AND firstAccepted >= closedAt AND secondAccepted >= closedAt",vec![json!(ctx.now),json!(scope_id)]).await?;
        }
        let current = first(
            ctx.db,
            "SELECT closedAt, boundaryAt FROM RetentionScope WHERE scopeId = ?",
            vec![json!(scope_id)],
        )
        .await?;
        return Ok(
            json!({"success":true,"pending":current.as_ref().is_some_and(|r|n(r,"closedAt")!=0)}),
        );
    }
    if n(&scope, "boundaryAt") != 0 && n(descriptor, "timestamp") <= n(&scope, "boundaryAt") {
        return Err(Error::new(
            409,
            "This removal belongs to an earlier relationship. Review the current contact and retry.",
        ));
    }
    close(
        ctx,
        &scope_id,
        if direct {
            None
        } else {
            Some(&proof.public_key)
        },
    )
    .await?;
    let mut result = purge(ctx, &scope_id).await?;
    result["success"] = json!(true);
    Ok(result)
}
