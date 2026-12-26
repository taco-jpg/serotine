//! Content-addressed encrypted payload storage and bounded legacy migration.
use crate::{
    Context, Error, Result,
    protocol::{hash, integer, js_json, n, s},
    storage::{ObjectStore, execute, first, rows},
};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const PREFIX: &str = "@r2:v2:";
pub const PAYLOAD_BYTES_SQL: &str = "CASE WHEN substr(encryptedData,1,7) = '@r2:v2:' THEN json_extract(substr(encryptedData,8),'$.bytes') ELSE LENGTH(CAST(encryptedData AS BLOB)) END";
fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}
fn bucket<'a>(ctx: &'a Context<'_>) -> Result<&'a dyn ObjectStore> {
    ctx.objects
        .ok_or_else(|| Error::unavailable("The serotine_files R2 binding is required"))
}
fn reference(text: &str) -> Result<Option<Value>> {
    let Some(raw) = text.strip_prefix(PREFIX) else {
        return Ok(None);
    };
    let r: Value = serde_json::from_str(raw)
        .map_err(|_| Error::unavailable("Invalid stored payload reference"))?;
    let key = s(&r, "key");
    let valid = if let Some(key) = key
        .strip_prefix("relay-payloads/v2/")
        .or_else(|| key.strip_prefix("relay-payloads/legacy-v2/"))
    {
        hash(key)
    } else if let Some(key) = key.strip_prefix("relay-payloads/scoped-v1/") {
        key.split_once('/')
            .is_some_and(|(scope, key)| hash(scope) && hash(key))
    } else {
        false
    };
    if !valid
        || !hash(s(&r, "sha256"))
        || integer(&r["bytes"]).is_none()
        || !(0..=2 * 1024 * 1024).contains(&n(&r, "bytes"))
    {
        return Err(Error::unavailable("Invalid stored payload reference"));
    }
    Ok(Some(r))
}
async fn read_object(files: &dyn ObjectStore, r: &Value) -> Result<String> {
    let data = files
        .get(s(r, "key"))
        .await?
        .ok_or_else(|| Error::unavailable("Relay payload unavailable"))?;
    if data.len() as i64 != n(r, "bytes") || digest(&data) != s(r, "sha256") {
        return Err(Error::unavailable("Relay payload integrity check failed"));
    }
    String::from_utf8(data).map_err(|_| Error::unavailable("Invalid relay payload encoding"))
}
async fn write(files: &dyn ObjectStore, text: &str, version: &str) -> Result<String> {
    let bytes = text.as_bytes();
    let sha = digest(bytes);
    let key = format!("relay-payloads/{version}/{sha}");
    files.put(&key, bytes.to_vec()).await?;
    Ok(format!(
        "{PREFIX}{}",
        js_json(&json!({"key":key,"bytes":bytes.len(),"sha256":sha}))
    ))
}
pub async fn store(ctx: &Context<'_>, text: &str, scope: Option<(&str, i64)>) -> Result<String> {
    let files = bucket(ctx)?;
    let Some((scope_id, timestamp)) = scope else {
        return write(files, text, "v2").await;
    };
    let bytes = text.as_bytes();
    let sha = digest(bytes);
    let generation = digest(js_json(&json!([timestamp, sha])).as_bytes());
    let key = format!("relay-payloads/scoped-v1/{scope_id}/{generation}");
    let reserved=execute(ctx.db,"INSERT OR IGNORE INTO RetentionObject(objectKey,scopeId,eventTimestamp,expiresAt) SELECT ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM RetentionScope WHERE scopeId = ? AND closedAt = 0 AND boundaryAt < ?)",
        vec![json!(key),json!(scope_id),json!(timestamp),json!(ctx.now+8*86_400_000),json!(scope_id),json!(timestamp)]).await?;
    if reserved == 0
        && first(
            ctx.db,
            "SELECT 1 FROM RetentionObject WHERE objectKey = ?",
            vec![json!(key)],
        )
        .await?
        .is_none()
    {
        return Err(Error::new(409, "Conversation retention has ended"));
    }
    files.put(&key, bytes.to_vec()).await?;
    let state = first(
        ctx.db,
        "SELECT closedAt, boundaryAt FROM RetentionScope WHERE scopeId = ?",
        vec![json!(scope_id)],
    )
    .await?;
    if state
        .as_ref()
        .is_none_or(|r| n(r, "closedAt") != 0 || timestamp <= n(r, "boundaryAt"))
    {
        files.delete(vec![key]).await?;
        return Err(Error::new(409, "Conversation retention has ended"));
    }
    Ok(format!(
        "{PREFIX}{}",
        js_json(&json!({"key":key,"bytes":bytes.len(),"sha256":sha}))
    ))
}
/// Hydrate all rows before exposing a page or advancing a sync cursor.
pub async fn hydrate(ctx: &Context<'_>, mut records: Vec<Value>) -> Result<Vec<Value>> {
    for row in &mut records {
        if let Some(r) = reference(s(row, "encryptedData"))? {
            let text = read_object(bucket(ctx)?, &r).await?;
            row["encryptedData"] = json!(text);
        }
    }
    Ok(records)
}
pub async fn migrate(ctx: &Context<'_>, limit: usize) -> Result<usize> {
    let files = bucket(ctx)?;
    let mut remaining = limit.clamp(1, 32);
    let mut migrated = 0;
    for table in ["RelayEvent", "RelayMessage", "Message"] {
        if first(
            ctx.db,
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
            vec![json!(table)],
        )
        .await?
        .is_none()
        {
            continue;
        }
        let records=rows(ctx.db,&format!("SELECT rowid AS sourceRowid, encryptedData FROM {table} WHERE substr(encryptedData,1,7) != ? ORDER BY rowid LIMIT ?"),vec![json!(PREFIX),json!(remaining)]).await?;
        for row in records {
            let text = s(&row, "encryptedData");
            let stored = write(
                files,
                text,
                if table == "Message" {
                    "legacy-v2"
                } else {
                    "v2"
                },
            )
            .await?;
            let parsed = reference(&stored)?
                .ok_or_else(|| Error::unavailable("Migration reference missing"))?;
            if read_object(files, &parsed).await? != text {
                return Err(Error::unavailable("Migration verification failed"));
            }
            migrated += execute(
                ctx.db,
                &format!(
                    "UPDATE {table} SET encryptedData = ? WHERE rowid = ? AND encryptedData = ?"
                ),
                vec![json!(stored), row["sourceRowid"].clone(), json!(text)],
            )
            .await? as usize;
            remaining -= 1;
            if remaining == 0 {
                return Ok(migrated);
            }
        }
    }
    Ok(migrated)
}
