//! Regular Serotine on Cloudflare Workers. Application handlers execute in Rust.
#![cfg(target_arch = "wasm32")]
mod call_hub;
pub mod providers;
mod realtime;
mod storage;
pub use call_hub::CallSignalingHub;
use futures::{
    StreamExt,
    future::{Either, select},
};
pub use realtime::RelayRealtimeStore;
use serde_json::{Value, json};
use serotine_core::{
    Error as ApiError,
    http::{self, ApiResponse, RequestMeta},
    storage::{Database, ObjectStore},
};
use std::{cell::Cell, collections::BTreeMap, time::Duration};
use wasm_bindgen::JsValue;
use worker::*;
thread_local! {static SCHEMA_READY:Cell<bool>=const{Cell::new(false)};}
pub fn now() -> i64 {
    js_sys::Date::now() as i64
}
pub fn variable(env: &Env, key: &str) -> Option<String> {
    env.var(key)
        .map(|v| v.to_string())
        .or_else(|_| env.secret(key).map(|v| v.to_string()))
        .ok()
}
pub fn config(env: &Env) -> serotine_core::Config {
    let pinned = option_env!("SEROTINE_COMPILED_MIGRATION_PINS").filter(|k| !k.is_empty());
    serotine_core::Config {
        v5_witness_keys: pinned
            .map(str::to_owned)
            .or_else(|| variable(env, "SEROTINE_V5_WITNESS_KEYS")),
        v5_preview: option_env!("SEROTINE_COMPILED_BUILD")
            .is_some_and(|build| build.split('/').nth(1) == Some("preview"))
            && variable(env, "SEROTINE_V5_PREVIEW").as_deref() == Some("1"),
        v5_migration: pinned.is_some(),
        v5_canary_hashes: option_env!("SEROTINE_COMPILED_CANARY_HASHES")
            .filter(|hashes| !hashes.is_empty())
            .map(str::to_owned),
        giphy_api_key: variable(env, "NEXT_PUBLIC_GIPHY_API_KEY"),
        summary_enabled: variable(env, "SUMMARY_AI_ENABLED").as_deref() == Some("true"),
        summary_model: variable(env, "SUMMARY_AI_MODEL"),
        stun_urls: variable(env, "CALL_STUN_URLS")
            .unwrap_or_else(|| "stun:stun.cloudflare.com:3478".into())
            .split(',')
            .map(|s| s.trim().into())
            .collect(),
    }
}
pub async fn ensure_schema(env: &Env) -> Result<()> {
    if SCHEMA_READY.with(Cell::get) {
        return Ok(());
    }
    let db = env.d1("serotine_db")?;
    storage::d1_query(&db,"CREATE TABLE IF NOT EXISTS RetiredIdentity(publicKey TEXT PRIMARY KEY,retiredAt INTEGER NOT NULL)",vec![]).await.map_err(|e|Error::RustError(e.message))?;
    let routed = storage::RoutedDb { env: env.clone() };
    serotine_core::schema::initialize(&routed)
        .await
        .map_err(|e| Error::RustError(e.message))?;
    SCHEMA_READY.with(|ready| ready.set(true));
    Ok(())
}
pub async fn bounded_body(
    request: &mut Request,
    limit: usize,
    timeout_ms: u64,
) -> serotine_core::Result<Vec<u8>> {
    let mut stream = request
        .stream()
        .map_err(|_| ApiError::bad("Invalid request body."))?;
    let operation = async {
        let mut body = Vec::with_capacity(limit.min(16 * 1024));
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| ApiError::bad("Invalid request body."))?;
            if body.len() + chunk.len() > limit {
                return Err(ApiError::new(413, "This request is too large."));
            }
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    };
    match select(
        Box::pin(operation),
        Box::pin(Delay::from(Duration::from_millis(timeout_ms))),
    )
    .await
    {
        Either::Left((value, _)) => value,
        Either::Right(_) => Err(ApiError::new(408, "This request timed out. Retry shortly.")),
    }
}
fn response(value: ApiResponse) -> Result<Response> {
    if let Some(reason) = &value.failure {
        console_error!("Request failed: {reason}");
    }
    let headers = Headers::new();
    for (key, value) in value.headers {
        headers.set(&key, &value)?;
    }
    Ok(Response::from_bytes(value.body)?
        .with_status(value.status)
        .with_headers(headers))
}
#[event(fetch)]
pub async fn main(mut request: Request, env: Env, runtime: worker::Context) -> Result<Response> {
    let url = request.url()?;
    let path = url.path().to_string();
    if path == serotine_core::socket::PATH {
        let namespace = env.durable_object("CALL_SIGNALING")?;
        return namespace
            .id_from_name("calls-v1")?
            .get_stub()?
            .fetch_with_request(request)
            .await;
    }
    if path == "/healthz" {
        return response(ApiResponse::json(
            json!({"ok":true,"service":"serotine","runtime":"rust",
                "build":option_env!("SEROTINE_COMPILED_BUILD")}),
            200,
        ));
    }
    if !path.starts_with("/api/") {
        let result = env.assets("ASSETS")?.fetch_request(request).await?;
        // Responses from a service binding may expose immutable Headers.
        // Cloning the headers keeps the original streaming body untouched.
        let headers = result.headers().clone();
        for (key, value) in [
            ("X-Content-Type-Options", "nosniff"),
            ("Referrer-Policy", "no-referrer"),
            ("X-Frame-Options", "DENY"),
            (
                "Permissions-Policy",
                "camera=(self), microphone=(self), geolocation=()",
            ),
        ] {
            headers.set(key, value)?;
        }
        return Ok(result.with_headers(headers));
    }
    let meta = RequestMeta {
        method: request.method().to_string(),
        path: path.clone(),
        origin: url.origin().ascii_serialization(),
        headers: request
            .headers()
            .entries()
            .map(|(k, v)| (k.to_ascii_lowercase(), v))
            .collect::<BTreeMap<_, _>>(),
    };
    let policy = match http::validate(&meta) {
        Ok(v) => v,
        Err(e) => return response(http::error_response(&path, e)),
    };
    if ensure_schema(&env).await.is_err() {
        return response(http::error_response(
            &path,
            ApiError::unavailable("Relay storage is unavailable."),
        ));
    }
    let db = storage::RoutedDb { env: env.clone() };
    let objects = env.bucket("serotine_files").ok().map(storage::Objects);
    let config = config(&env);
    let turn = providers::TurnProvider { env: env.clone() };
    // Binding lookup does not invoke inference. Missing bindings must remain
    // unavailable before the core reserves a nonce or consumes request quota.
    let ai = (path == "/api/plugins/summary" && config.summary_enabled && env.ai("AI").is_ok())
        .then(|| providers::AiProvider {
            env: env.clone(),
            signal: request.signal(),
        });
    let mut context = serotine_core::Context {
        db: &db,
        objects: objects.as_ref().map(|o| o as &dyn ObjectStore),
        now: now(),
        config: &config,
        call_configuration: Some(&turn),
        summary_provider: ai
            .as_ref()
            .map(|provider| provider as &dyn serotine_core::summary::SummaryProvider),
    };
    let mut output = if meta.method == "PUT" {
        let authorized = match http::prepare_upload(&context, &meta).await {
            Ok(v) => v,
            Err(e) => return response(http::error_response(&path, e)),
        };
        let bytes = match bounded_body(
            &mut request,
            authorized.expected_length(),
            policy.timeout_ms,
        )
        .await
        {
            Ok(v) => v,
            Err(e) => return response(http::error_response(&path, e)),
        };
        context.now = now();
        http::complete_upload(&context, authorized, bytes).await
    } else {
        let body = if meta.method == "GET" {
            vec![]
        } else {
            match bounded_body(&mut request, policy.limit, policy.timeout_ms).await {
                Ok(v) => v,
                Err(e) => return response(http::error_response(&path, e)),
            }
        };
        context.now = now();
        http::handle(&context, &meta, &body).await
    };
    if path == "/api/calls"
        && let Ok(mut value) = serde_json::from_slice::<Value>(&output.body)
    {
        let peers = value
            .as_object_mut()
            .and_then(|v| v.remove("_notify"))
            .and_then(|v| v.as_array().cloned())
            .unwrap_or_default();
        output.body = serde_json::to_vec(&value)?;
        if output.status == 200 && value["success"] != false && !peers.is_empty() {
            let env = env.clone();
            runtime.wait_until(async move {
                let _ = notify(&env, peers).await;
            });
        }
    }
    response(output)
}
async fn notify(env: &Env, peers: Vec<Value>) -> Result<()> {
    let peers: Vec<_> = peers
        .into_iter()
        .filter(|p| p.as_str().is_some_and(serotine_core::protocol::public_key))
        .take(20)
        .collect();
    let namespace = env.durable_object("CALL_SIGNALING")?;
    let stub = namespace.id_from_name("calls-v1")?.get_stub()?;
    let mut init = RequestInit::new();
    init.with_method(Method::Post)
        .with_body(Some(JsValue::from_str(&json!({"peers":peers}).to_string())));
    stub.fetch_with_request(Request::new_with_init(
        "https://calls.internal/notify",
        &init,
    )?)
    .await?;
    Ok(())
}
#[event(scheduled)]
pub async fn scheduled(_event: ScheduledEvent, env: Env, runtime: ScheduleContext) {
    runtime.wait_until(async move {
        if maintenance(&env).await.is_err() {
            console_error!(
                "Serotine storage maintenance is incomplete; the next scheduled run will retry."
            );
        }
    });
}
async fn maintenance(env: &Env) -> serotine_core::Result<()> {
    ensure_schema(env).await.map_err(storage::unavailable)?;
    let db = storage::RoutedDb { env: env.clone() };
    let objects = storage::Objects(env.bucket("serotine_files").map_err(storage::unavailable)?);
    let config = config(env);
    let context = serotine_core::Context {
        db: &db,
        objects: Some(&objects),
        now: now(),
        config: &config,
        call_configuration: None,
        summary_provider: None,
    };
    serotine_core::retention::maintain(&context).await?;
    let migrated = serotine_core::payloads::migrate(&context, 16).await?;
    for table in ["RelayEvent", "RelayMessage"] {
        db.query(&format!("DELETE FROM {table} WHERE rowid IN (SELECT rowid FROM {table} WHERE expiresAt<=? LIMIT 128)"),vec![json!(context.now)]).await?;
    }
    serotine_core::files::cleanup(&context, 4).await?;
    console_log!(
        "{}",
        json!({"metric":"serotine.payload_migration","migrated":migrated})
    );
    Ok(())
}
