//! Native Rust runtime for the regular Serotine messenger.
pub mod providers;
pub mod storage;
use axum::{
    Router,
    body::Body,
    extract::{
        State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, Request, Response, StatusCode, Uri, header},
    response::IntoResponse,
    routing::{any, get},
};
use futures::{StreamExt, executor::block_on};
use providers::TurnProvider;
use serde_json::{Value, json};
use serotine_core::{
    Config, Context, Error, Result, auth, calls, files,
    http::{self, ApiResponse, RequestMeta},
    payloads, protocol, retention, schema, socket,
};
use std::{
    collections::{BTreeMap, HashMap},
    net::SocketAddr,
    path::PathBuf,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use storage::{FilesystemObjects, SqliteDatabase};
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};
use tower::ServiceExt;
use tower_http::services::{ServeDir, ServeFile};

#[derive(Clone)]
pub struct Options {
    pub listen: SocketAddr,
    pub database: PathBuf,
    pub objects: PathBuf,
    pub assets: PathBuf,
    pub public_origin: String,
    pub config: Config,
    pub turn_key_id: Option<String>,
    pub turn_api_token: Option<String>,
}
#[derive(Clone)]
struct Peer {
    public_key: Option<String>,
    notify: mpsc::Sender<()>,
}
#[derive(Default)]
struct Hub {
    peers: HashMap<String, Peer>,
}
pub struct Runtime {
    pub database: SqliteDatabase,
    pub objects: FilesystemObjects,
    pub config: Config,
    pub origin: String,
    pub assets: PathBuf,
    turn: TurnProvider,
    hub: Mutex<Hub>,
    sockets: Arc<Semaphore>,
    unauthenticated: Arc<Semaphore>,
}
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(i64::MAX as u128) as i64
}
impl Runtime {
    /// Run startup on a blocking thread; it creates private storage and performs
    /// additive schema initialization before the listener accepts requests.
    pub fn open(options: Options) -> Result<Self> {
        let url = reqwest::Url::parse(&options.public_origin)
            .map_err(|_| Error::bad("Invalid public origin."))?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || !url.username().is_empty()
            || url.password().is_some()
            || url.query().is_some()
            || url.fragment().is_some()
            || !matches!(url.path(), "" | "/")
        {
            return Err(Error::bad(
                "Public origin must contain only a scheme, host and optional port.",
            ));
        }
        let database = SqliteDatabase::open(&options.database)?;
        block_on(schema::initialize(&database))?;
        let objects = FilesystemObjects::new(&options.objects)?;
        let mut config = options.config;
        // Workers AI is an explicit binding. The native runtime has no such
        // binding, so it must not send conversation plaintext to another host.
        config.summary_enabled = false;
        let turn = TurnProvider {
            stun_urls: config.stun_urls.clone(),
            key_id: options.turn_key_id,
            api_token: options.turn_api_token,
        };
        Ok(Self {
            database,
            objects,
            config,
            origin: url.origin().ascii_serialization(),
            assets: options.assets,
            turn,
            hub: Mutex::new(Hub::default()),
            sockets: Arc::new(Semaphore::new(socket::MAX_SOCKETS)),
            unauthenticated: Arc::new(Semaphore::new(socket::MAX_UNAUTHENTICATED)),
        })
    }
    fn context(&self, now: i64) -> Context<'_> {
        Context {
            db: &self.database,
            objects: Some(&self.objects),
            now,
            config: &self.config,
            call_configuration: Some(&self.turn),
            summary_provider: None,
        }
    }
    fn notify(&self, addresses: &[String]) {
        if let Ok(hub) = self.hub.lock() {
            for peer in hub.peers.values() {
                if peer
                    .public_key
                    .as_ref()
                    .is_some_and(|key| addresses.contains(key))
                {
                    let _ = peer.notify.try_send(());
                }
            }
        }
    }
    fn register_peer(&self, id: &str, key: Option<String>, notify: mpsc::Sender<()>) {
        if let Ok(mut hub) = self.hub.lock() {
            hub.peers.insert(
                id.to_owned(),
                Peer {
                    public_key: key,
                    notify,
                },
            );
        }
    }
    fn remove_peer(&self, id: &str) {
        if let Ok(mut hub) = self.hub.lock() {
            hub.peers.remove(id);
        }
    }
}
pub fn app(runtime: Arc<Runtime>) -> Router {
    Router::new()
        .route(socket::PATH, get(socket_upgrade))
        .route("/api/{*path}", any(api))
        .route("/api", any(not_found))
        .route("/healthz", get(health))
        .fallback(static_file)
        .with_state(runtime)
}
async fn health() -> Response<Body> {
    response(ApiResponse::json(
        json!({"status":"ok","service":"serotine","runtime":"rust"}),
        200,
    ))
}
async fn not_found() -> Response<Body> {
    response(ApiResponse::json(
        json!({"success":false,"error":"Not found."}),
        404,
    ))
}
fn response(value: ApiResponse) -> Response<Body> {
    let mut response = Response::new(Body::from(value.body));
    *response.status_mut() =
        StatusCode::from_u16(value.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    for (name, value) in value.headers {
        if let (Ok(name), Ok(value)) = (
            header::HeaderName::try_from(name),
            header::HeaderValue::try_from(value),
        ) {
            response.headers_mut().insert(name, value);
        }
    }
    response
}
fn meta(state: &Runtime, request: &Request<Body>) -> RequestMeta {
    RequestMeta {
        method: request.method().to_string(),
        path: request.uri().path().to_owned(),
        origin: state.origin.clone(),
        headers: request
            .headers()
            .iter()
            .filter_map(|(k, v)| {
                v.to_str()
                    .ok()
                    .map(|v| (k.as_str().to_owned(), v.to_owned()))
            })
            .collect::<BTreeMap<_, _>>(),
    }
}
async fn read_body(body: Body, limit: usize, timeout: u64) -> Result<Vec<u8>> {
    tokio::time::timeout(Duration::from_millis(timeout), async move {
        let mut stream = body.into_data_stream();
        let mut bytes = Vec::new();
        while let Some(chunk) = stream.next().await {
            let chunk = chunk.map_err(|_| Error::bad("Invalid request body."))?;
            if chunk.len() > limit.saturating_sub(bytes.len()) {
                return Err(Error::new(413, "This request is too large."));
            }
            bytes.extend_from_slice(&chunk);
        }
        Ok(bytes)
    })
    .await
    .map_err(|_| Error::new(408, "Request timed out. Retry the action."))?
}
async fn api(State(state): State<Arc<Runtime>>, request: Request<Body>) -> Response<Body> {
    let meta = meta(&state, &request);
    let policy = match http::validate(&meta) {
        Ok(value) => value,
        Err(error) => return response(http::error_response(&meta.path, error)),
    };
    if meta.method == "PUT" {
        let prepare_state = state.clone();
        let prepare_meta = meta.clone();
        let authorized = tokio::task::spawn_blocking(move || {
            block_on(http::prepare_upload(
                &prepare_state.context(now_ms()),
                &prepare_meta,
            ))
        })
        .await;
        let authorized = match authorized {
            Ok(Ok(v)) => v,
            Ok(Err(error)) => return response(http::error_response(&meta.path, error)),
            Err(_) => {
                return response(http::error_response(
                    &meta.path,
                    Error::unavailable("Upload unavailable."),
                ));
            }
        };
        let bytes = match read_body(
            request.into_body(),
            authorized.expected_length(),
            policy.timeout_ms,
        )
        .await
        {
            Ok(bytes) => bytes,
            Err(error) => return response(http::error_response(&meta.path, error)),
        };
        let result = tokio::task::spawn_blocking(move || {
            block_on(http::complete_upload(
                &state.context(now_ms()),
                authorized,
                bytes,
            ))
        })
        .await;
        return response(result.unwrap_or_else(|_| {
            http::error_response("/api/files", Error::unavailable("Upload unavailable."))
        }));
    }
    let bytes = match read_body(request.into_body(), policy.limit, policy.timeout_ms).await {
        Ok(bytes) => bytes,
        Err(error) => return response(http::error_response(&meta.path, error)),
    };
    let path = meta.path.clone();
    let result = tokio::task::spawn_blocking(move || {
        let mut result = block_on(http::handle(&state.context(now_ms()), &meta, &bytes));
        if meta.path == "/api/calls"
            && let Ok(mut value) = serde_json::from_slice::<Value>(&result.body)
            && let Some(notify) = value
                .as_object_mut()
                .and_then(|o| o.shift_remove("_notify"))
        {
            let addresses = notify
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| v.as_str().map(str::to_owned))
                .collect::<Vec<_>>();
            state.notify(&addresses);
            result.body = serde_json::to_vec(&value).unwrap_or_default();
        }
        result
    })
    .await;
    response(result.unwrap_or_else(|_| {
        http::error_response(&path, Error::unavailable("Request unavailable."))
    }))
}
fn decode_segment(segment: &str) -> Option<String> {
    let bytes = segment.as_bytes();
    let mut decoded = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' {
            let pair = std::str::from_utf8(bytes.get(i + 1..i + 3)?).ok()?;
            decoded.push(u8::from_str_radix(pair, 16).ok()?);
            i += 3;
        } else {
            decoded.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8(decoded).ok()
}
fn spa_path(path: &str) -> bool {
    let path = path.trim_end_matches('/');
    if matches!(path, "" | "/login" | "/chat" | "/chat/communities") {
        return true;
    }
    let Some(segment) = path.strip_prefix("/chat/").filter(|s| !s.contains('/')) else {
        return false;
    };
    decode_segment(segment).is_some_and(|s| {
        let s = s.to_lowercase();
        protocol::public_key(&s) || protocol::valid_group_address(&s)
    })
}
async fn static_file(State(state): State<Arc<Runtime>>, request: Request<Body>) -> Response<Body> {
    if !matches!(request.method().as_str(), "GET" | "HEAD") {
        return response(ApiResponse::json(
            json!({"success":false,"error":"Method not allowed."}),
            405,
        ));
    }
    if request.uri().path().starts_with("/api/") {
        return not_found().await;
    }
    let spa = spa_path(request.uri().path());
    // A mistyped address is a page to read, not an empty answer. A missing file, with its extension, stays one.
    let page_address = request.uri().path().starts_with("/chat/")
        || request
            .uri()
            .path()
            .rsplit('/')
            .next()
            .is_some_and(|name| !name.contains('.'));
    let missing_page = !spa
        && page_address
        && (request
            .headers()
            .get("sec-fetch-mode")
            .is_some_and(|mode| mode == "navigate")
            || request
                .headers()
                .get(header::ACCEPT)
                .and_then(|accept| accept.to_str().ok())
                .is_some_and(|accept| {
                    accept.split(',').any(|media_type| {
                        media_type
                            .split(';')
                            .next()
                            .is_some_and(|kind| kind.trim().eq_ignore_ascii_case("text/html"))
                    })
                }));
    let method = request.method().clone();
    let headers = request.headers().clone();
    let result = ServeDir::new(&state.assets)
        .append_index_html_on_directories(false)
        .oneshot(request)
        .await;
    let mut result = match result {
        Ok(value) => value.map(Body::new),
        Err(_) => return not_found().await,
    };
    if result.status() == StatusCode::NOT_FOUND && (spa || missing_page) {
        let mut request = Request::new(Body::empty());
        *request.method_mut() = method;
        *request.headers_mut() = headers;
        if missing_page {
            // The client renders the invalid-address page from this document.
            // It needs the full shell even if a prior document was cached.
            request.headers_mut().remove(header::IF_NONE_MATCH);
            request.headers_mut().remove(header::IF_MODIFIED_SINCE);
            request.headers_mut().remove(header::RANGE);
        }
        result = match ServeFile::new(state.assets.join("index.html"))
            .oneshot(request)
            .await
        {
            Ok(value) => value.map(Body::new),
            Err(_) => return not_found().await,
        };
        if missing_page && result.status().is_success() {
            *result.status_mut() = StatusCode::NOT_FOUND;
        }
    }
    result.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        header::HeaderValue::from_static("nosniff"),
    );
    result.headers_mut().insert(
        header::REFERRER_POLICY,
        header::HeaderValue::from_static("no-referrer"),
    );
    result.headers_mut().insert(
        header::X_FRAME_OPTIONS,
        header::HeaderValue::from_static("DENY"),
    );
    if spa || missing_page {
        result.headers_mut().insert(
            header::CACHE_CONTROL,
            header::HeaderValue::from_static("no-store"),
        );
    }
    result
}
async fn socket_upgrade(
    State(state): State<Arc<Runtime>>,
    headers: HeaderMap,
    uri: Uri,
    ws: WebSocketUpgrade,
) -> Response<Body> {
    let Ok(url) = reqwest::Url::parse(&state.origin) else {
        return not_found().await;
    };
    let h = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    if let Some(status) = socket::upgrade_error(
        "GET",
        uri.path(),
        uri.query(),
        url.scheme(),
        url.host_str().unwrap_or(""),
        &state.origin,
        h("origin"),
        h("sec-fetch-site"),
        h("upgrade"),
    ) {
        return response(ApiResponse::json(
            json!({"success":false,"error":"Open Serotine directly to use calling."}),
            status,
        ));
    }
    let Ok(total) = state.sockets.clone().try_acquire_owned() else {
        return response(ApiResponse::json(
            json!({"success":false,"error":"Calling is busy. Retry shortly."}),
            503,
        ));
    };
    let Ok(unauth) = state.unauthenticated.clone().try_acquire_owned() else {
        return response(ApiResponse::json(
            json!({"success":false,"error":"Calling is busy. Retry shortly."}),
            503,
        ));
    };
    ws.max_frame_size(socket::REQUEST_BYTES)
        .max_message_size(socket::REQUEST_BYTES)
        .on_upgrade(move |socket| socket_connection(state, socket, total, unauth))
        .into_response()
}
async fn socket_close(socket: &mut WebSocket, close: socket::Close) {
    let _ = socket
        .send(Message::Close(Some(CloseFrame {
            code: close.code,
            reason: close.reason.into(),
        })))
        .await;
}
async fn socket_action(state: Arc<Runtime>, body: Value) -> (u16, Value) {
    tokio::task::spawn_blocking(move || {
        let now = now_ms();
        let result = async {
            let action = body["action"]
                .as_str()
                .ok_or_else(|| Error::bad("Invalid calling request."))?;
            let proof: protocol::RequestProof = serde_json::from_value(body["proof"].clone())
                .map_err(|_| Error::new(401, auth::MALFORMED_PROOF))?;
            calls::handle(&state.context(now), action, &body["data"], &proof).await
        };
        match block_on(result) {
            Ok(mut value) => {
                value["serverTime"] = json!(now);
                (200, value)
            }
            Err(error) => {
                let response = http::error_response("/api/calls", error);
                (
                    response.status,
                    serde_json::from_slice(&response.body).unwrap_or_else(
                        |_| json!({"success":false,"error":"Calling is temporarily unavailable."}),
                    ),
                )
            }
        }
    })
    .await
    .unwrap_or_else(|_| {
        (
            503,
            json!({"success":false,"error":"Calling is temporarily unavailable."}),
        )
    })
}
async fn socket_connection(
    state: Arc<Runtime>,
    mut stream: WebSocket,
    _total: OwnedSemaphorePermit,
    unauth: OwnedSemaphorePermit,
) {
    let id = uuid::Uuid::new_v4().to_string();
    let (notify, mut changed) = mpsc::channel(1);
    state.register_peer(&id, None, notify);
    let mut unauth = Some(unauth);
    let mut connection = socket::State::new(state.origin.clone(), now_ms());
    loop {
        let wait =
            Duration::from_millis(connection.deadline().saturating_sub(now_ms()).max(0) as u64);
        tokio::select! {
            _=tokio::time::sleep(wait)=>{
                let unacked=connection.unacked.iter().any(|r|r.sent_at+30_000<=now_ms());
                socket_close(&mut stream,if unacked {socket::Close::new(4008,"Calling client is too slow. Reconnect.")}else{socket::Close::new(4001,"Reconnect calling.")}).await;break;
            }
            message=changed.recv()=>{
                if message.is_none(){break;}
                if connection.mark_changed() && stream.send(Message::Text("{\"type\":\"changed\"}".into())).await.is_err(){break;}
            }
            message=stream.recv()=>{
                let Some(Ok(message))=message else {break;};
                match message {
                    Message::Text(text)=>{
                        let request=match connection.begin(text.as_str(),now_ms()) {
                            Ok(Some(request))=>request,Ok(None)=>continue,Err(close)=>{socket_close(&mut stream,close).await;break;}
                        };
                        let (status,body)=socket_action(state.clone(),request.body.clone()).await;
                        // Count and enroll identities while holding one hub lock,
                        // so concurrent authentication cannot exceed the cap.
                        let reply={
                            let mut hub=match state.hub.lock(){Ok(h)=>h,Err(_)=>break};
                            let public=request.body["proof"]["publicKey"].as_str().unwrap_or("");
                            let count=hub.peers.iter().filter(|(peer_id,peer)|*peer_id!=&id&&peer.public_key.as_deref()==Some(public)).count();
                            let reply=connection.finish(&request,status,body,now_ms(),count);
                            if reply.is_ok() && let Some(peer)=hub.peers.get_mut(&id){peer.public_key=connection.public_key.clone();}
                            reply
                        };
                        let reply=match reply{Ok(reply)=>reply,Err(close)=>{socket_close(&mut stream,close).await;break;}};
                        if connection.public_key.is_some(){drop(unauth.take());}
                        if stream.send(Message::Text(reply.text.into())).await.is_err(){break;}
                        state.notify(&reply.notify);
                        if let Some(close)=reply.close{socket_close(&mut stream,close).await;break;}
                    }
                    Message::Ping(bytes)=>{if stream.send(Message::Pong(bytes)).await.is_err(){break;}},
                    Message::Pong(_)=>{},Message::Close(_)=>break,
                    Message::Binary(_)=>{socket_close(&mut stream,socket::Close::new(1008,"Invalid calling frame.")).await;break;},
                }
            }
        }
    }
    state.remove_peer(&id);
}
/// Bounded five-minute cleanup. Failures retry on the next tick and never undo
/// terminal state or advance a delivery cursor.
pub async fn maintain(state: Arc<Runtime>) -> Result<()> {
    tokio::task::spawn_blocking(move ||block_on(async {
        let ctx=state.context(now_ms());
        retention::maintain(&ctx).await?;
        payloads::migrate(&ctx,16).await?;
        for table in ["RelayEvent","RelayMessage"] {
            serotine_core::storage::execute(ctx.db,&format!("DELETE FROM {table} WHERE rowid IN (SELECT rowid FROM {table} WHERE expiresAt <= ? LIMIT 128)"),vec![json!(ctx.now)]).await?;
        }
        files::cleanup(&ctx,4).await?;Ok(())
    })).await.map_err(|_|Error::unavailable("Maintenance could not complete."))?
}
