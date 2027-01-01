//! Transport policy shared by the native server and Cloudflare Worker.
use crate::{
    Context, Error, Result, auth, calls, direct, files, groups,
    protocol::{self, RequestProof, exact},
    relay, retention, summary,
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
#[derive(Debug, Clone)]
pub struct ApiResponse {
    pub status: u16,
    pub headers: BTreeMap<String, String>,
    pub body: Vec<u8>,
    /// Why the server itself failed, for its log. The caller is never told.
    pub failure: Option<String>,
}
impl ApiResponse {
    pub fn bytes(body: Vec<u8>, status: u16, content_type: &str) -> Self {
        Self {
            status,
            body,
            failure: None,
            headers: BTreeMap::from([
                ("content-type".into(), content_type.into()),
                ("cache-control".into(), "no-store, max-age=0".into()),
                ("x-content-type-options".into(), "nosniff".into()),
                ("referrer-policy".into(), "no-referrer".into()),
                ("x-frame-options".into(), "DENY".into()),
                (
                    "permissions-policy".into(),
                    "camera=(self), microphone=(self), geolocation=()".into(),
                ),
            ]),
        }
    }
    pub fn json(value: Value, status: u16) -> Self {
        Self::bytes(
            serde_json::to_vec(&value).unwrap_or_default(),
            status,
            "application/json; charset=utf-8",
        )
    }
}
#[derive(Debug, Clone)]
pub struct RequestMeta {
    pub method: String,
    pub path: String,
    /// Public URL origin supplied by the trusted runtime adapter.
    pub origin: String,
    pub headers: BTreeMap<String, String>,
}
impl RequestMeta {
    pub fn header(&self, key: &str) -> Option<&str> {
        self.headers.get(key).map(String::as_str)
    }
}
#[derive(Debug, Clone, Copy)]
pub struct BodyPolicy {
    pub limit: usize,
    pub timeout_ms: u64,
}
const INVALID_RELAY: &str = "Invalid messaging request. Reload Serotine and try again.";
fn invalid(path: &str) -> &'static str {
    match path {
        "/api/relay" => INVALID_RELAY,
        "/api/calls" => "Invalid calling request.",
        "/api/files" => "Invalid file upload request.",
        "/api/groups" => "Invalid group request.",
        "/api/retention" => "Invalid retention request.",
        "/api/direct" => "Invalid direct setup.",
        _ => "Invalid summary request. Review the preview again.",
    }
}
pub fn validate(meta: &RequestMeta) -> Result<BodyPolicy> {
    let (method, limit, timeout_ms) = match meta.path.as_str() {
        "/api/relay" => (
            "POST",
            if meta.header("x-serotine-events") == Some("1") {
                160 * 1024
            } else {
                1_950_000 + 16 * 1024
            },
            10_000,
        ),
        "/api/calls" => ("POST", 192 * 1024, 10_000),
        "/api/files" if meta.method == "GET" => ("GET", 0, 10_000),
        "/api/files" if meta.method == "PUT" => ("PUT", 4 * 1024 * 1024 + 16, 60_000),
        "/api/files" => ("POST", 32 * 1024, 60_000),
        "/api/groups" => ("POST", 20_000, 10_000),
        "/api/retention" => ("POST", 32_000, 10_000),
        "/api/direct" => ("POST", 36 * 1024, 10_000),
        "/api/plugins/summary" => ("POST", 80_000, 10_000),
        "/api/giphy/config" => ("GET", 0, 10_000),
        _ => return Err(Error::new(404, "Not found.")),
    };
    if meta.method != method {
        return Err(Error::new(405, "Method not allowed."));
    }
    let strict = matches!(meta.path.as_str(), "/api/groups" | "/api/plugins/summary");
    if meta.path != "/api/giphy/config"
        && ((strict && meta.header("origin").is_none())
            || meta.header("origin").is_some_and(|o| o != meta.origin)
            || meta.header("sec-fetch-site").is_some_and(|s| {
                s != "same-origin" && (s != "none" || meta.path == "/api/plugins/summary")
            }))
    {
        return Err(Error::new(403, "Open Serotine directly to reconnect."));
    }
    if method == "POST"
        && !meta
            .header("content-type")
            .and_then(|s| s.split(';').next())
            .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
    {
        return Err(Error::new(415, invalid(&meta.path)));
    }
    if method == "PUT" && meta.header("content-type") != Some("application/octet-stream") {
        return Err(Error::new(415, "Invalid file chunk request."));
    }
    if meta
        .header("content-length")
        .and_then(|s| s.parse::<u64>().ok())
        .is_some_and(|n| n > limit as u64)
    {
        return Err(Error::new(413, "This request is too large."));
    }
    Ok(BodyPolicy { limit, timeout_ms })
}
pub fn error_response(path: &str, error: Error) -> ApiResponse {
    let failure = (error.status >= 500).then(|| crate::storage::loggable(&error.message));
    let error = if error.status >= 500 && error.code.is_none() {
        Error::unavailable(match path {
            "/api/relay" => {
                "The messaging relay is temporarily unavailable. Reconnect shortly. Sends have not been confirmed."
            }
            "/api/files" => "File storage is temporarily unavailable. Retry the upload.",
            "/api/calls" => {
                "Calling is temporarily unavailable. Your conversation is still available."
            }
            "/api/retention" => {
                "Server cleanup could not finish. Retry; a closed conversation stays closed while cleanup is pending."
            }
            _ => "This service is temporarily unavailable. Please retry.",
        })
    } else {
        error
    };
    ApiResponse {
        failure,
        ..ApiResponse::json(error.body(), error.status)
    }
}
fn envelope(bytes: &[u8], path: &str) -> Result<(String, Value, RequestProof)> {
    let value: Value = serde_json::from_slice(bytes).map_err(|_| Error::bad(invalid(path)))?;
    let version = if path == "/api/relay" { 2 } else { 1 };
    if path == "/api/relay" && value["version"] != version {
        return Err(Error::new(
            409,
            "This Serotine tab uses an unsupported messaging version. Reload the app and reconnect.",
        ));
    }
    if !exact(&value, &["version", "action", "data", "proof"], &[])
        || value["version"] != version
        || !value["data"].is_object()
    {
        return Err(Error::bad(invalid(path)));
    }
    let action = value["action"]
        .as_str()
        .ok_or_else(|| Error::bad(invalid(path)))?
        .to_string();
    let proof: RequestProof = serde_json::from_value(value["proof"].clone())
        .map_err(|_| Error::new(401, auth::MALFORMED_PROOF))?;
    if !auth::proof_shape(&proof) {
        return Err(Error::new(401, auth::MALFORMED_PROOF));
    }
    Ok((action, value["data"].clone(), proof))
}
fn cursor(v: &Value, legacy: bool) -> bool {
    let fields = if legacy {
        vec!["createdAt", "id", "senderPubKey"]
    } else {
        vec!["createdAt", "id"]
    };
    exact(v, &fields, &[])
        && protocol::integer(&v["createdAt"]).is_some_and(|n| n >= 0)
        && v["id"].as_str().is_some_and(protocol::id)
        && (!legacy || v["senderPubKey"].as_str().is_some_and(protocol::public_key))
}
fn relay_shape(action: &str, data: &Value, proof: &RequestProof) -> bool {
    let peer = |field: &str| data[field].as_str().is_some_and(protocol::public_key);
    let id = |field: &str| data[field].as_str().is_some_and(protocol::id);
    let packet = |limit: usize| {
        data["encryptedData"]
            .as_str()
            .is_some_and(|s| s.encode_utf16().count() >= 32 && s.len() <= limit)
    };
    match action {
        "keys:publish" => {
            exact(data, &["address", "kem", "verification", "binding"], &[])
                && data["address"] == proof.public_key
        }
        "keys:read" => exact(data, &["address"], &[]) && peer("address"),
        "identity:retire" => exact(data, &[], &[]),
        "event:send" => {
            exact(
                data,
                &["id", "recipientPubKey", "encryptedData"],
                &["retention"],
            ) && id("id")
                && peer("recipientPubKey")
                && packet(128_000)
        }
        "event:sync" => {
            exact(data, &[], &["after", "retentionScopes"])
                && data
                    .get("after")
                    .is_none_or(|a| protocol::integer(a).is_some_and(|n| n >= 0))
                && data.get("retentionScopes").is_none_or(|v| {
                    v.as_array().is_some_and(|scopes| {
                        scopes.len() <= 100
                            && scopes
                                .iter()
                                .all(|v| v.as_str().is_some_and(protocol::hash))
                            && scopes
                                .iter()
                                .collect::<std::collections::HashSet<_>>()
                                .len()
                                == scopes.len()
                    })
                })
        }
        "message:inbox" => {
            exact(data, &[], &["after"]) && data.get("after").is_none_or(|v| cursor(v, true))
        }
        "message:send" => {
            exact(data, &["id", "recipientPubKey", "encryptedData"], &[])
                && id("id")
                && peer("recipientPubKey")
                && packet(1_950_000)
        }
        "message:list" => {
            exact(data, &["senderPubKey"], &["after"])
                && peer("senderPubKey")
                && data.get("after").is_none_or(|v| cursor(v, false))
        }
        "message:ack" => {
            exact(data, &["id", "senderPubKey"], &[]) && id("id") && peer("senderPubKey")
        }
        "signal:send" => {
            exact(data, &["recipientPubKey", "encryptedData"], &[])
                && peer("recipientPubKey")
                && packet(64_000)
        }
        "signal:read" => exact(data, &["senderPubKey"], &[]) && peer("senderPubKey"),
        _ => false,
    }
}
pub async fn prepare_upload(
    ctx: &Context<'_>,
    meta: &RequestMeta,
) -> Result<files::AuthorizedChunk> {
    validate(meta)?;
    if meta.method != "PUT" || meta.path != "/api/files" {
        return Err(Error::bad("Invalid file chunk request."));
    }
    let header = meta
        .header("x-serotine-file-request")
        .filter(|s| s.len() <= 32 * 1024)
        .ok_or_else(|| Error::bad("Invalid file chunk request."))?;
    let (action, data, proof) = envelope(header.as_bytes(), &meta.path)?;
    if action != "file:chunk" {
        return Err(Error::bad("Invalid file chunk request."));
    }
    files::prepare_chunk(ctx, &data, &proof).await
}
pub async fn complete_upload(
    ctx: &Context<'_>,
    authorized: files::AuthorizedChunk,
    body: Vec<u8>,
) -> ApiResponse {
    match files::commit_chunk(ctx, authorized, body).await {
        Ok(value) => ApiResponse::json(value, 200),
        Err(error) => error_response("/api/files", error),
    }
}
pub async fn handle(ctx: &Context<'_>, meta: &RequestMeta, body: &[u8]) -> ApiResponse {
    match dispatch(ctx, meta, body).await {
        Ok(response) => response,
        Err(error) => error_response(&meta.path, error),
    }
}
async fn dispatch(ctx: &Context<'_>, meta: &RequestMeta, body: &[u8]) -> Result<ApiResponse> {
    let policy = validate(meta)?;
    if body.len() > policy.limit {
        return Err(Error::new(413, "This request is too large."));
    }
    if meta.method == "GET" {
        return Ok(ApiResponse::json(
            if meta.path == "/api/files" {
                files::configuration(ctx)
            } else {
                json!({"apiKey":ctx.config.giphy_api_key.as_deref().map(str::trim).filter(|s|!s.is_empty() && s.len()<=512)})
            },
            200,
        ));
    }
    if meta.method == "PUT" {
        return Err(Error::bad(
            "File chunks require an authenticated upload stream.",
        ));
    }
    let (action, data, proof) = envelope(body, &meta.path)?;
    let result = match meta.path.as_str() {
        "/api/relay" => {
            let event = matches!(action.as_str(), "event:send" | "event:sync");
            if meta.header("x-serotine-events") == Some("1") && !event {
                return Err(Error::bad(INVALID_RELAY));
            }
            let limit = if action == "message:send" {
                1_950_000 + 16 * 1024
            } else if event {
                160 * 1024
            } else {
                80 * 1024
            };
            if body.len() > limit {
                return Err(Error::new(
                    413,
                    "This messaging request is too large. Use smaller files or shorten your message and try again.",
                ));
            }
            if action.starts_with("v5:") {
                return Ok(ApiResponse::json(
                    crate::v5::handle(ctx, &action, &data, &proof).await?,
                    200,
                ));
            }
            if !relay_shape(&action, &data, &proof) {
                return Err(Error::bad(INVALID_RELAY));
            }
            relay::handle(ctx, &action, &data, &proof).await?
        }
        "/api/calls" => {
            let mut value = calls::handle(ctx, &action, &data, &proof).await?;
            value["serverTime"] = json!(ctx.now);
            value
        }
        "/api/direct" => direct::handle(ctx, &action, &data, &proof).await?,
        "/api/groups" => groups::handle(ctx, &action, &data, &proof).await?,
        "/api/retention" => retention::handle(ctx, &action, &data, &proof).await?,
        "/api/files" => match files::handle_request(ctx, &action, &data, &proof).await? {
            files::FileResponse::Json(value) => value,
            files::FileResponse::Bytes { bytes, digest } => {
                let mut response = ApiResponse::bytes(bytes, 200, "application/octet-stream");
                response
                    .headers
                    .insert("x-serotine-file-digest".into(), digest);
                response
                    .headers
                    .insert("content-disposition".into(), "attachment".into());
                response
                    .headers
                    .insert("content-length".into(), response.body.len().to_string());
                return Ok(response);
            }
        },
        "/api/plugins/summary" => {
            if action != summary::ACTION {
                return Err(Error::bad(invalid(&meta.path)));
            }
            summary::handle(ctx, &data, &proof).await?
        }
        _ => return Err(Error::new(404, "Not found.")),
    };
    Ok(ApiResponse::json(result, 200))
}
