//! Staged, capability-protected encrypted files. Filenames and decryption keys
//! never reach the relay. SQL reservations and conditional object writes retain
//! the deployed upload protocol's concurrency and cleanup guarantees.
use crate::{
    Context, Error, Result, auth,
    protocol::{self, AUTH_WINDOW_MS, RequestProof},
    retention,
    storage::{Database, ObjectStore, Query, execute, first, rows},
};
use serde::Deserialize;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub const MAX_FILE_UPLOAD_BYTES: i64 = 1024 * 1024 * 1024;
pub const FILE_UPLOAD_CHUNK_BYTES: i64 = 4 * 1024 * 1024;
pub const FILE_UPLOAD_TAG_BYTES: i64 = 16;
pub const FILE_UPLOAD_STAGING_TTL_MS: i64 = 86_400_000;
pub const FILE_UPLOAD_RETENTION_TTL_MS: i64 = 30 * 86_400_000;
pub const FILE_UPLOAD_OWNER_QUOTA_BYTES: i64 = 5 * MAX_FILE_UPLOAD_BYTES;
pub const FILE_UPLOAD_TOTAL_QUOTA_BYTES: i64 = 50 * MAX_FILE_UPLOAD_BYTES;

pub const FILE_SCHEMA: &[&str] = &[
    "CREATE TABLE IF NOT EXISTS FileUpload (uploadId TEXT PRIMARY KEY, owner TEXT NOT NULL, size INTEGER NOT NULL, chunkCount INTEGER NOT NULL, accessHash TEXT NOT NULL, status TEXT NOT NULL, createdAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, reservedBytes INTEGER NOT NULL, cleanupAt INTEGER NOT NULL DEFAULT 0, deletedAt INTEGER)",
    "CREATE INDEX IF NOT EXISTS idx_file_upload_owner ON FileUpload(owner, status)",
    "CREATE INDEX IF NOT EXISTS idx_file_upload_cleanup ON FileUpload(status, expiresAt, cleanupAt)",
    "CREATE TABLE IF NOT EXISTS FileUploadChunk (uploadId TEXT NOT NULL, chunkIndex INTEGER NOT NULL, size INTEGER NOT NULL, digest TEXT NOT NULL, ready INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uploadId, chunkIndex))",
    "CREATE TABLE IF NOT EXISTS FileDelivery(uploadId TEXT PRIMARY KEY, messageId TEXT NOT NULL, manifestHash TEXT NOT NULL, scopeId TEXT NOT NULL, kind TEXT NOT NULL, sentAt INTEGER NOT NULL, required TEXT NOT NULL, completed TEXT NOT NULL DEFAULT '[]')",
    "CREATE INDEX IF NOT EXISTS idx_file_delivery_scope ON FileDelivery(scopeId)",
    "CREATE TABLE IF NOT EXISTS FileUploadTombstone(uploadId TEXT PRIMARY KEY, owner TEXT NOT NULL, retiredAt INTEGER NOT NULL)",
];

#[derive(Debug)]
pub enum FileResponse {
    Json(Value),
    Bytes { bytes: Vec<u8>, digest: String },
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct UploadRow {
    upload_id: String,
    owner: String,
    size: i64,
    chunk_count: i64,
    access_hash: String,
    status: String,
    expires_at: i64,
    cleanup_at: i64,
    deleted_at: Option<i64>,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ChunkRow {
    size: i64,
    digest: String,
    ready: i64,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct DeliveryRow {
    message_id: String,
    manifest_hash: String,
    scope_id: String,
    kind: String,
    sent_at: i64,
    required: String,
}

/// Produced only after the signed metadata is authenticated and its nonce is
/// consumed. HTTP adapters must obtain this before reading the binary body.
#[derive(Debug)]
pub struct AuthorizedChunk {
    row: UploadRow,
    owner: String,
    index: i64,
    size: i64,
    digest: String,
}
impl AuthorizedChunk {
    pub fn expected_length(&self) -> usize {
        self.size as usize
    }
}

fn invalid() -> Error {
    Error::bad("Invalid file upload request. Reload Serotine and retry.")
}
fn unavailable() -> Error {
    Error::new(503, "Large file uploads are not configured on this server. The site owner needs to connect the private serotine_files R2 bucket.")
        .with_code("files-unavailable")
}
fn expired() -> Error {
    Error::new(
        410,
        "This file upload expired or was removed. Attach the file again.",
    )
    .with_code("file-expired")
}
fn storage_error() -> Error {
    Error::unavailable("File storage is temporarily unavailable. Retry the upload.")
}
fn object_store<'a>(ctx: &'a Context<'_>) -> Result<&'a dyn ObjectStore> {
    ctx.objects.ok_or_else(unavailable)
}
fn file_key(upload: &str, index: i64) -> String {
    format!("encrypted-files/v1/{upload}/{index}")
}
fn receipt(row: &UploadRow) -> Value {
    json!({"success":true,"uploadId":row.upload_id,"status":row.status,"expiresAt":row.expires_at})
}
fn decode<T: serde::de::DeserializeOwned>(v: Value) -> Result<T> {
    serde_json::from_value(v).map_err(|_| storage_error())
}
fn shape(data: &Value, fields: &[&str]) -> Result<()> {
    if protocol::exact(data, fields, &[]) {
        Ok(())
    } else {
        Err(invalid())
    }
}
fn active(row: &UploadRow, now: i64) -> Result<()> {
    if row.status == "deleted" || row.expires_at <= now {
        Err(expired())
    } else {
        Ok(())
    }
}
pub fn chunk_count(size: i64) -> i64 {
    (size + FILE_UPLOAD_CHUNK_BYTES - 1) / FILE_UPLOAD_CHUNK_BYTES
}
pub fn chunk_size(size: i64, index: i64) -> i64 {
    FILE_UPLOAD_CHUNK_BYTES.min(size - index * FILE_UPLOAD_CHUNK_BYTES) + FILE_UPLOAD_TAG_BYTES
}
pub fn digest(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

pub fn configuration(ctx: &Context<'_>) -> Value {
    json!({"success":true,"available":ctx.objects.is_some(),"maxFileBytes":MAX_FILE_UPLOAD_BYTES,
        "chunkBytes":FILE_UPLOAD_CHUNK_BYTES,"stagingTtlMs":FILE_UPLOAD_STAGING_TTL_MS,
        "retentionTtlMs":FILE_UPLOAD_RETENTION_TTL_MS})
}

/// Called by the application bootstrap. Existing D1 tables and indexes keep
/// their names and schema; no data-copy or key migration is part of the port.
pub async fn ensure_schema(db: &dyn Database) -> Result<()> {
    db.batch(
        FILE_SCHEMA
            .iter()
            .map(|sql| Query::new(*sql, vec![]))
            .collect(),
    )
    .await?;
    Ok(())
}

async fn authorize(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<()> {
    auth::verify_request(action, data, proof, ctx.now)?;
    object_store(ctx)?;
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
    let changed = execute(ctx.db,
        "INSERT OR IGNORE INTO RequestNonce(publicKey, nonce, action, expiresAt) VALUES (?, ?, ?, ?)",
        vec![json!(proof.public_key),json!(proof.nonce),json!(action),json!(ctx.now.max(proof.timestamp) + AUTH_WINDOW_MS)]).await?;
    if changed != 1 {
        return Err(Error::new(
            409,
            "This file request was already used. Retry the action.",
        ));
    }
    let row = first(ctx.db, "SELECT COUNT(*) AS count FROM RequestNonce WHERE publicKey = ? AND action = ? AND expiresAt > ?",
        vec![json!(proof.public_key),json!(action),json!(ctx.now)]).await?;
    let limit = match action {
        "file:init" => 20,
        "file:cleanup" => 6,
        _ => 600,
    };
    if row
        .as_ref()
        .is_some_and(|r| protocol::n(r, "count") > limit)
    {
        return Err(Error::new(
            429,
            "Too many file requests. Wait a minute and retry.",
        ));
    }
    Ok(())
}

async fn row_for(db: &dyn Database, upload_id: &str, owner: Option<&str>) -> Result<UploadRow> {
    if !protocol::id(upload_id) {
        return Err(invalid());
    }
    let row: UploadRow = decode(
        first(
            db,
            "SELECT * FROM FileUpload WHERE uploadId = ?",
            vec![json!(upload_id)],
        )
        .await?
        .ok_or_else(|| Error::new(404, "This file upload is unavailable."))?,
    )?;
    if owner.is_some_and(|owner| owner != row.owner) {
        return Err(Error::new(404, "This file upload is unavailable."));
    }
    Ok(row)
}

/// Tombstone before physical deletion, and keep bounded hourly/daily sweeps.
/// Cancellation cannot revoke an already published capability.
async fn delete_upload(ctx: &Context<'_>, row: &UploadRow, cancel_only: bool) -> Result<bool> {
    let files = object_store(ctx)?;
    let changed = if row.status == "deleted" {
        1
    } else {
        execute(ctx.db,
            "UPDATE FileUpload SET status = 'deleted', deletedAt = COALESCE(deletedAt, ?), cleanupAt = 0 WHERE uploadId = ? AND ((? = 1 AND status IN ('staged', 'ready', 'deleted')) OR (? = 0 AND (status = 'deleted' OR expiresAt <= ? OR owner IN (SELECT publicKey FROM RetiredIdentity))))",
            vec![json!(ctx.now),json!(row.upload_id),json!(i64::from(cancel_only)),json!(i64::from(cancel_only)),json!(ctx.now)]).await?
    };
    if changed == 0 {
        return Ok(false);
    }
    execute(
        ctx.db,
        "INSERT OR IGNORE INTO FileUploadTombstone(uploadId, owner, retiredAt) VALUES (?, ?, ?)",
        vec![json!(row.upload_id), json!(row.owner), json!(ctx.now)],
    )
    .await?;
    files
        .delete(
            (0..row.chunk_count)
                .map(|index| file_key(&row.upload_id, index))
                .collect(),
        )
        .await?;
    execute(
        ctx.db,
        "DELETE FROM FileUploadChunk WHERE uploadId = ?",
        vec![json!(row.upload_id)],
    )
    .await?;
    execute(
        ctx.db,
        "DELETE FROM FileDelivery WHERE uploadId = ?",
        vec![json!(row.upload_id)],
    )
    .await?;
    let next = ctx.now
        + if row.cleanup_at > 0 {
            86_400_000
        } else {
            3_600_000
        };
    execute(ctx.db, "UPDATE FileUpload SET reservedBytes = 0, cleanupAt = ? WHERE uploadId = ? AND status = 'deleted'",
        vec![json!(next),json!(row.upload_id)]).await?;
    Ok(true)
}

pub async fn cleanup(ctx: &Context<'_>, limit: usize) -> Result<usize> {
    let entries = rows(ctx.db,
        "SELECT * FROM FileUpload WHERE (status != 'deleted' AND (expiresAt <= ? OR owner IN (SELECT publicKey FROM RetiredIdentity))) OR (status = 'deleted' AND cleanupAt <= ?) ORDER BY cleanupAt, expiresAt LIMIT ?",
        vec![json!(ctx.now),json!(ctx.now),json!(limit.clamp(1,4))]).await?;
    let count = entries.len();
    for value in entries {
        let row: UploadRow = decode(value)?;
        delete_upload(ctx, &row, false).await?;
        if row
            .deleted_at
            .is_some_and(|time| time < ctx.now - 32 * 86_400_000)
        {
            execute(
                ctx.db,
                "DELETE FROM FileUploadChunk WHERE uploadId = ?",
                vec![json!(row.upload_id)],
            )
            .await?;
            execute(ctx.db, "DELETE FROM FileUpload WHERE uploadId = ? AND status = 'deleted' AND reservedBytes = 0", vec![json!(row.upload_id)]).await?;
        }
    }
    Ok(count)
}

pub async fn handle_request(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<FileResponse> {
    let fields: &[&str] = match action {
        "file:init" => &["uploadId", "size", "chunkCount", "accessHash"],
        "file:read" => &["uploadId", "index", "capability"],
        "file:cleanup" => &[],
        "file:delivery" => &[
            "uploadId",
            "messageId",
            "manifestHash",
            "recipients",
            "scope",
        ],
        "file:received" => &["uploadId", "messageId", "manifestHash", "capability"],
        "file:complete" | "file:publish" | "file:delete" => &["uploadId"],
        _ => return Err(invalid()),
    };
    shape(data, fields)?;
    authorize(ctx, action, data, proof).await?;
    let files = object_store(ctx)?;
    if action == "file:cleanup" {
        cleanup(ctx, 4).await?;
        return Ok(FileResponse::Json(json!({"success":true})));
    }
    let upload_id = protocol::s(data, "uploadId");
    if action == "file:init" {
        let size = protocol::integer(&data["size"]).ok_or_else(invalid)?;
        if !protocol::id(upload_id)
            || !protocol::hash(protocol::s(data, "accessHash"))
            || !(1..=MAX_FILE_UPLOAD_BYTES).contains(&size)
            || protocol::integer(&data["chunkCount"]) != Some(chunk_count(size))
        {
            return Err(invalid());
        }
        cleanup(ctx, 2).await?;
        execute(ctx.db,
            "INSERT OR IGNORE INTO FileUpload(uploadId, owner, size, chunkCount, accessHash, status, createdAt, expiresAt, reservedBytes) SELECT ?, ?, ?, ?, ?, 'staged', ?, ?, ? WHERE (SELECT COALESCE(SUM(reservedBytes), 0) FROM FileUpload WHERE owner = ?) <= ? AND (SELECT COALESCE(SUM(reservedBytes), 0) FROM FileUpload) <= ? AND (SELECT COUNT(*) FROM FileUpload WHERE owner = ? AND status != 'deleted') < 100 AND NOT EXISTS(SELECT 1 FROM FileUploadTombstone WHERE uploadId = ?)",
            vec![json!(upload_id),json!(proof.public_key),json!(size),json!(chunk_count(size)),data["accessHash"].clone(),json!(ctx.now),json!(ctx.now+FILE_UPLOAD_STAGING_TTL_MS),json!(size),json!(proof.public_key),json!(FILE_UPLOAD_OWNER_QUOTA_BYTES-size),json!(FILE_UPLOAD_TOTAL_QUOTA_BYTES-size),json!(proof.public_key),json!(upload_id)]).await?;
        let row: UploadRow = decode(
            first(
                ctx.db,
                "SELECT * FROM FileUpload WHERE uploadId = ?",
                vec![json!(upload_id)],
            )
            .await?
            .ok_or_else(|| {
                Error::new(
                    429,
                    "File storage is full. Remove old uploads or retry after they expire.",
                )
                .with_code("file-quota")
            })?,
        )?;
        if row.owner != proof.public_key
            || row.size != size
            || row.chunk_count != chunk_count(size)
            || row.access_hash != protocol::s(data, "accessHash")
        {
            return Err(Error::new(
                409,
                "This upload identifier is already in use. Attach the file again.",
            ));
        }
        active(&row, ctx.now)?;
        return Ok(FileResponse::Json(receipt(&row)));
    }
    if matches!(action, "file:received" | "file:read")
        && protocol::id(upload_id)
        && first(
            ctx.db,
            "SELECT 1 FROM FileUploadTombstone WHERE uploadId = ?",
            vec![json!(upload_id)],
        )
        .await?
        .is_some()
    {
        return if action == "file:received" {
            Ok(FileResponse::Json(json!({"success":true})))
        } else {
            Err(expired())
        };
    }
    let owner = if matches!(action, "file:read" | "file:received") {
        None
    } else {
        Some(proof.public_key.as_str())
    };
    let row = row_for(ctx.db, upload_id, owner).await?;
    if action == "file:delete" {
        delete_upload(ctx, &row, true).await?;
        return Ok(FileResponse::Json(receipt(
            &row_for(ctx.db, upload_id, Some(&proof.public_key)).await?,
        )));
    }
    active(&row, ctx.now)?;
    if action == "file:delivery" {
        if !protocol::id(protocol::s(data, "messageId"))
            || !protocol::hash(protocol::s(data, "manifestHash"))
            || !protocol::unique_keys(&data["recipients"], 20)
            || data["recipients"].as_array().is_none_or(Vec::is_empty)
            || !protocol::valid_retention_descriptor(&data["scope"], ctx.now)
            || row.status != "published"
        {
            return Err(invalid());
        }
        let scope = &data["scope"];
        let scope_id = retention::register(ctx, scope, &proof.public_key, None).await?;
        retention::assert_open(ctx, &scope_id, protocol::n(scope, "timestamp")).await?;
        let recipients = data["recipients"].as_array().ok_or_else(invalid)?;
        if protocol::s(scope, "kind") == "direct"
            && recipients
                .iter()
                .any(|peer| peer != &scope["first"] && peer != &scope["second"])
        {
            return Err(invalid());
        }
        let chunks = rows(ctx.db,"SELECT digest FROM FileUploadChunk WHERE uploadId = ? AND ready = 1 ORDER BY chunkIndex",vec![json!(upload_id)]).await?;
        let hashes: Vec<_> = chunks
            .iter()
            .map(|chunk| protocol::s(chunk, "digest"))
            .collect();
        if chunks.len() as i64 != row.chunk_count
            || digest(protocol::js_json(&json!(hashes)).as_bytes())
                != protocol::s(data, "manifestHash")
        {
            return Err(invalid());
        }
        let mut recipients: Vec<_> = recipients.iter().filter_map(Value::as_str).collect();
        recipients.sort_unstable();
        let required = protocol::js_json(&json!(recipients));
        execute(ctx.db,
            "INSERT OR IGNORE INTO FileDelivery(uploadId,messageId,manifestHash,scopeId,kind,sentAt,required) SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS(SELECT 1 FROM RetentionScope s WHERE s.scopeId = ? AND s.closedAt = 0 AND s.boundaryAt < ? AND NOT EXISTS(SELECT 1 FROM GroupAuthority g WHERE s.kind = 'group' AND g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0))",
            vec![json!(upload_id),data["messageId"].clone(),data["manifestHash"].clone(),json!(scope_id),scope["kind"].clone(),scope["timestamp"].clone(),json!(required),json!(scope_id),scope["timestamp"].clone()]).await?;
        let delivery = first(
            ctx.db,
            "SELECT * FROM FileDelivery WHERE uploadId = ?",
            vec![json!(upload_id)],
        )
        .await?
        .map(decode::<DeliveryRow>)
        .transpose()?;
        if delivery.as_ref().is_none_or(|d| {
            d.message_id != protocol::s(data, "messageId")
                || d.manifest_hash != protocol::s(data, "manifestHash")
                || d.scope_id != scope_id
                || d.required != required
        }) {
            return Err(Error::new(
                409,
                "This attachment is already assigned to a different message or its conversation ended.",
            ));
        }
        let ttl = if protocol::s(scope, "kind") == "community" {
            30
        } else {
            7
        };
        execute(
            ctx.db,
            "UPDATE FileUpload SET expiresAt = MIN(expiresAt, ?) WHERE uploadId = ?",
            vec![json!(ctx.now + ttl * 86_400_000), json!(upload_id)],
        )
        .await?;
        return Ok(FileResponse::Json(receipt(
            &row_for(ctx.db, upload_id, None).await?,
        )));
    }
    let delivery = first(
        ctx.db,
        "SELECT * FROM FileDelivery WHERE uploadId = ?",
        vec![json!(upload_id)],
    )
    .await?
    .map(decode::<DeliveryRow>)
    .transpose()?;
    if let Some(d) = &delivery
        && first(ctx.db,
            "SELECT 1 FROM RetentionScope s WHERE s.scopeId = ? AND (s.closedAt > 0 OR s.boundaryAt >= ? OR (s.kind = 'group' AND EXISTS(SELECT 1 FROM GroupAuthority g WHERE g.groupId = 'group:' || s.namespaceKey AND g.admin = s.owner AND g.terminalAt > 0)))",
            vec![json!(d.scope_id),json!(d.sent_at)]).await?.is_some()
    {
        return Err(Error::new(410,"This conversation ended. Its server attachment copy is unavailable.").with_code("file-expired"));
    }
    if action == "file:received" {
        let authorized = delivery.as_ref().is_some_and(|d| {
            d.message_id == protocol::s(data, "messageId")
                && d.manifest_hash == protocol::s(data, "manifestHash")
                && protocol::hash(protocol::s(data, "capability"))
                && row.access_hash == digest(protocol::s(data, "capability").as_bytes())
                && serde_json::from_str::<Vec<String>>(&d.required)
                    .is_ok_and(|members| members.contains(&proof.public_key))
        });
        if !authorized {
            return Err(Error::new(
                403,
                "This attachment completion is not authorized.",
            ));
        }
        execute(ctx.db,"UPDATE FileDelivery SET completed = json_insert(completed, '$[#]', ?) WHERE uploadId = ? AND NOT EXISTS(SELECT 1 FROM json_each(completed) WHERE value = ?)",
            vec![json!(proof.public_key),json!(upload_id),json!(proof.public_key)]).await?;
        if delivery.as_ref().is_some_and(|d| d.kind != "community") {
            execute(ctx.db,
                "UPDATE FileUpload SET status = 'deleted', deletedAt = ?, cleanupAt = 0 WHERE uploadId = ? AND status = 'published' AND EXISTS(SELECT 1 FROM FileDelivery d WHERE d.uploadId = FileUpload.uploadId AND json_array_length(d.completed) = json_array_length(d.required))",
                vec![json!(ctx.now),json!(upload_id)]).await?;
            let current = row_for(ctx.db, upload_id, None).await?;
            if current.status == "deleted" {
                delete_upload(ctx, &current, false).await?;
            }
        }
        return Ok(FileResponse::Json(json!({"success":true})));
    }
    if action == "file:read" {
        let index = protocol::integer(&data["index"]).ok_or_else(invalid)?;
        if !protocol::hash(protocol::s(data, "capability")) || index < 0 || index >= row.chunk_count
        {
            return Err(invalid());
        }
        if row.status != "published"
            || row.access_hash != digest(protocol::s(data, "capability").as_bytes())
        {
            return Err(Error::new(
                404,
                "This file is unavailable or you do not have access.",
            ));
        }
        let chunk: ChunkRow = decode(
            first(
                ctx.db,
                "SELECT * FROM FileUploadChunk WHERE uploadId = ? AND chunkIndex = ? AND ready = 1",
                vec![json!(upload_id), json!(index)],
            )
            .await?
            .ok_or_else(|| Error::new(404, "This file is unavailable."))?,
        )?;
        let bytes = files
            .get(&file_key(upload_id, index))
            .await?
            .filter(|bytes| bytes.len() as i64 == chunk.size)
            .ok_or_else(|| Error::new(404, "This file is unavailable."))?;
        return Ok(FileResponse::Bytes {
            bytes,
            digest: chunk.digest,
        });
    }
    if action == "file:complete" {
        execute(ctx.db,
            "UPDATE FileUpload SET status = 'ready' WHERE uploadId = ? AND owner = ? AND status = 'staged' AND expiresAt > ? AND (SELECT COUNT(*) FROM FileUploadChunk WHERE uploadId = ? AND ready = 1) = chunkCount AND (SELECT COALESCE(SUM(size), 0) FROM FileUploadChunk WHERE uploadId = ? AND ready = 1) = size + 16 * chunkCount",
            vec![json!(upload_id),json!(proof.public_key),json!(ctx.now),json!(upload_id),json!(upload_id)]).await?;
    } else {
        execute(ctx.db,"UPDATE FileUpload SET status = 'published', expiresAt = ? WHERE uploadId = ? AND owner = ? AND status = 'ready' AND expiresAt > ?",
            vec![json!(ctx.now+FILE_UPLOAD_RETENTION_TTL_MS),json!(upload_id),json!(proof.public_key),json!(ctx.now)]).await?;
    }
    let updated = row_for(ctx.db, upload_id, Some(&proof.public_key)).await?;
    active(&updated, ctx.now)?;
    if updated.status == "staged" || (action == "file:publish" && updated.status != "published") {
        return Err(Error::new(
            409,
            "The file is still uploading. Wait for it to finish and retry.",
        ));
    }
    Ok(FileResponse::Json(receipt(&updated)))
}

pub async fn purge_scope(ctx: &Context<'_>, scope_id: &str) -> Result<usize> {
    let entries = rows(ctx.db,
        "SELECT f.* FROM FileUpload f JOIN FileDelivery d ON d.uploadId = f.uploadId JOIN RetentionScope s ON s.scopeId = d.scopeId WHERE d.scopeId = ? AND (s.closedAt > 0 OR s.boundaryAt >= d.sentAt) LIMIT 4",
        vec![json!(scope_id)]).await?;
    let count = entries.len();
    for value in entries {
        let mut row: UploadRow = decode(value)?;
        execute(
            ctx.db,
            "UPDATE FileUpload SET expiresAt = MIN(expiresAt, ?) WHERE uploadId = ?",
            vec![json!(ctx.now), json!(row.upload_id)],
        )
        .await?;
        row.expires_at = row.expires_at.min(ctx.now);
        delete_upload(ctx, &row, false).await?;
    }
    Ok(count)
}
pub async fn purge_scope_attachments(ctx: &Context<'_>, scope_id: &str) -> Result<()> {
    purge_scope(ctx, scope_id).await?;
    Ok(())
}

pub async fn prepare_chunk(
    ctx: &Context<'_>,
    data: &Value,
    proof: &RequestProof,
) -> Result<AuthorizedChunk> {
    shape(data, &["uploadId", "index", "size", "digest"])?;
    let index = protocol::integer(&data["index"]).ok_or_else(invalid)?;
    let size = protocol::integer(&data["size"]).ok_or_else(invalid)?;
    if !protocol::id(protocol::s(data, "uploadId"))
        || !protocol::hash(protocol::s(data, "digest"))
        || index < 0
    {
        return Err(invalid());
    }
    authorize(ctx, "file:chunk", data, proof).await?;
    let row = row_for(
        ctx.db,
        protocol::s(data, "uploadId"),
        Some(&proof.public_key),
    )
    .await?;
    active(&row, ctx.now)?;
    if index >= row.chunk_count || size != chunk_size(row.size, index) {
        return Err(invalid());
    }
    Ok(AuthorizedChunk {
        row,
        owner: proof.public_key.clone(),
        index,
        size,
        digest: protocol::s(data, "digest").to_owned(),
    })
}

/// Commit with a fresh Context timestamp after the adapter finishes its bounded
/// body read. Conditional object writes never replace an existing chunk.
pub async fn commit_chunk(
    ctx: &Context<'_>,
    authorized: AuthorizedChunk,
    bytes: Vec<u8>,
) -> Result<Value> {
    let AuthorizedChunk {
        row,
        owner,
        index,
        size,
        digest: expected_digest,
    } = authorized;
    if bytes.len() as i64 != size || digest(&bytes) != expected_digest {
        return Err(Error::bad(
            "The uploaded file chunk failed its integrity check. Retry the upload.",
        ));
    }
    let chunk = first(
        ctx.db,
        "SELECT * FROM FileUploadChunk WHERE uploadId = ? AND chunkIndex = ?",
        vec![json!(row.upload_id), json!(index)],
    )
    .await?
    .map(decode::<ChunkRow>)
    .transpose()?;
    if chunk
        .as_ref()
        .is_some_and(|chunk| chunk.digest != expected_digest || chunk.size != size)
    {
        return Err(Error::new(
            409,
            "This file chunk is already finalized or has changed. Attach the file again.",
        ));
    }
    if chunk.as_ref().is_some_and(|chunk| chunk.ready != 0) {
        active(
            &row_for(ctx.db, &row.upload_id, Some(&owner)).await?,
            ctx.now,
        )?;
        return Ok(json!({"success":true}));
    }
    let current = row_for(ctx.db, &row.upload_id, Some(&owner)).await?;
    active(&current, ctx.now)?;
    if current.status != "staged" {
        return Err(Error::new(409, "This file upload is already finalized."));
    }
    let files = object_store(ctx)?;
    let key = file_key(&row.upload_id, index);
    if !files.put_if_absent(&key, bytes).await? {
        let existing = files.get(&key).await?;
        if existing
            .is_none_or(|bytes| bytes.len() as i64 != size || digest(&bytes) != expected_digest)
        {
            return Err(Error::new(
                409,
                "This file chunk is already finalized or has changed. Attach the file again.",
            ));
        }
    }
    execute(ctx.db,
        "INSERT INTO FileUploadChunk(uploadId, chunkIndex, size, digest, ready) SELECT ?, ?, ?, ?, 1 WHERE EXISTS (SELECT 1 FROM FileUpload WHERE uploadId = ? AND owner = ? AND status = 'staged' AND expiresAt > ?) ON CONFLICT(uploadId,chunkIndex) DO UPDATE SET ready = 1 WHERE FileUploadChunk.ready = 0 AND FileUploadChunk.digest = excluded.digest AND FileUploadChunk.size = excluded.size",
        vec![json!(row.upload_id),json!(index),json!(size),json!(expected_digest),json!(row.upload_id),json!(owner),json!(ctx.now)]).await?;
    let after = row_for(ctx.db, &row.upload_id, Some(&owner)).await?;
    if after.status == "deleted" || after.expires_at <= ctx.now {
        files.delete(vec![key]).await?;
        return Err(expired());
    }
    Ok(json!({"success":true}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ciphertext_chunks_preserve_plaintext_limits_and_authentication_tags() {
        assert_eq!(chunk_count(1), 1);
        assert_eq!(chunk_size(1, 0), 17);
        assert_eq!(chunk_count(FILE_UPLOAD_CHUNK_BYTES), 1);
        assert_eq!(
            chunk_size(FILE_UPLOAD_CHUNK_BYTES, 0),
            FILE_UPLOAD_CHUNK_BYTES + 16
        );
        assert_eq!(chunk_count(FILE_UPLOAD_CHUNK_BYTES + 1), 2);
        assert_eq!(chunk_size(FILE_UPLOAD_CHUNK_BYTES + 1, 1), 17);
        assert_eq!(chunk_count(MAX_FILE_UPLOAD_BYTES), 256);
        assert_eq!(
            digest(b"abc"),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }
}
