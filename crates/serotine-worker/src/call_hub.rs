//! Hibernating WebSocket signaling for the regular messenger.
use futures::{
    StreamExt,
    future::{Either, select},
};
use serde_json::{Value, json};
use serotine_core::{calls, protocol::RequestProof, socket};
use std::time::Duration;
use worker::{
    Delay, DurableObject, Env, Request, Response, Result, State, WebSocket,
    WebSocketIncomingMessage, WebSocketPair, durable_object,
};

// No mode argument: worker-rs exports fetch, alarm and all WebSocket callbacks.
#[durable_object]
pub struct CallSignalingHub {
    state: State,
    env: Env,
}
fn alive(ws: &WebSocket) -> bool {
    let native: &web_sys::WebSocket = ws.as_ref();
    native.ready_state() == 1
}
fn attached(ws: &WebSocket) -> Option<socket::State> {
    ws.deserialize_attachment().ok().flatten()
}
fn close(ws: &WebSocket, error: socket::Close) {
    let _ = ws.close(Some(error.code), Some(error.reason));
}
fn alarm_time(at: i64) -> worker::ScheduledTime {
    worker::ScheduledTime::new(js_sys::Date::new(&wasm_bindgen::JsValue::from_f64(
        at as f64,
    )))
}

impl CallSignalingHub {
    fn diagnostic(&self, value: Value) {
        if crate::variable(&self.env, "SEROTINE_CALL_SOCKET_DIAGNOSTICS").as_deref() == Some("true")
        {
            worker::console_log!("{}", value);
        }
    }
    async fn schedule(&self, at: i64) -> Result<()> {
        let storage = self.state.storage();
        if storage.get_alarm().await?.is_none_or(|alarm| alarm > at) {
            let now = crate::now();
            let deadline = at.max(now + 1);
            storage.set_alarm(alarm_time(deadline)).await?;
            self.diagnostic(json!({"metric":"serotine.call_socket_alarm","phase":"scheduled","now":now,"deadline":deadline}));
        }
        Ok(())
    }
    fn wake(&self, targets: &[String]) -> Result<()> {
        for other in self.state.get_websockets() {
            if !alive(&other) {
                continue;
            }
            let Some(mut recipient) = attached(&other) else {
                continue;
            };
            if recipient
                .public_key
                .as_ref()
                .is_none_or(|key| !targets.contains(key))
                || !recipient.mark_changed()
            {
                continue;
            }
            other.serialize_attachment(&recipient)?;
            if other.send_with_str("{\"type\":\"changed\"}").is_err() {
                close(
                    &other,
                    socket::Close::new(1011, "Calling connection failed."),
                );
            }
        }
        Ok(())
    }
    /// Namespace-only notification route. The ingress Worker never forwards an
    /// arbitrary path here; only an authenticated successful call can use it.
    async fn notify(&self, mut request: Request) -> Result<Response> {
        let mut bytes = Vec::with_capacity(4096);
        let mut stream = request.stream()?;
        while let Some(chunk) = stream.next().await {
            let chunk = chunk?;
            if bytes.len() + chunk.len() > 4096 {
                return Response::error("Invalid notification", 413);
            }
            bytes.extend_from_slice(&chunk);
        }
        let value: Value = match serde_json::from_slice(&bytes) {
            Ok(value) => value,
            Err(_) => return Response::error("Invalid notification", 400),
        };
        if !serotine_core::protocol::exact(&value, &["peers"], &[]) {
            return Response::error("Invalid notification", 400);
        }
        let Some(peers) = value["peers"].as_array() else {
            return Response::error("Invalid notification", 400);
        };
        if peers.len() > 20
            || peers.iter().any(|p| {
                p.as_str()
                    .is_none_or(|p| !serotine_core::protocol::public_key(p))
            })
        {
            return Response::error("Invalid notification", 400);
        }
        let targets = peers
            .iter()
            .filter_map(|p| p.as_str().map(str::to_owned))
            .collect::<Vec<_>>();
        self.wake(&targets)?;
        Response::from_json(&json!({"success": true}))
    }
    async fn operation(&self, request: &socket::Request) -> (u16, Value) {
        if crate::ensure_schema(&self.env).await.is_err() {
            return unavailable();
        }
        let proof: RequestProof = match serde_json::from_value(request.body["proof"].clone()) {
            Ok(proof) => proof,
            Err(_) => {
                return (
                    401,
                    json!({"success":false,"error":"Identity verification failed because the request was incomplete or invalid. Reload Serotine and retry."}),
                );
            }
        };
        let db = crate::storage::RoutedDb {
            env: self.env.clone(),
        };
        let objects = self
            .env
            .bucket("serotine_files")
            .ok()
            .map(crate::storage::Objects);
        let config = crate::config(&self.env);
        let provider = crate::providers::TurnProvider {
            env: self.env.clone(),
        };
        let ctx = serotine_core::Context {
            db: &db,
            objects: objects
                .as_ref()
                .map(|o| o as &dyn serotine_core::storage::ObjectStore),
            now: crate::now(),
            config: &config,
            call_configuration: Some(&provider),
            summary_provider: None,
        };
        match calls::handle(
            &ctx,
            request.body["action"].as_str().unwrap_or(""),
            &request.body["data"],
            &proof,
        )
        .await
        {
            Ok(mut body) => {
                body["serverTime"] = json!(crate::now());
                (200, body)
            }
            Err(error) => (error.status, error.body()),
        }
    }
}
fn unavailable() -> (u16, Value) {
    (
        503,
        json!({"success":false,"error":"Calling signaling is temporarily unavailable. Retry shortly."}),
    )
}

impl DurableObject for CallSignalingHub {
    fn new(state: State, env: Env) -> Self {
        Self { state, env }
    }
    async fn fetch(&self, request: Request) -> Result<Response> {
        let url = request.url()?;
        if request.method() == worker::Method::Post && url.path() == "/notify" {
            return self.notify(request).await;
        }
        let origin = url.origin().ascii_serialization();
        let origin_header = request.headers().get("origin")?;
        let site = request.headers().get("sec-fetch-site")?;
        let upgrade = request.headers().get("upgrade")?;
        let method = request.method().to_string();
        if let Some(status) = socket::upgrade_error(
            &method,
            url.path(),
            url.query(),
            url.scheme(),
            url.host_str().unwrap_or(""),
            &origin,
            origin_header.as_deref(),
            site.as_deref(),
            upgrade.as_deref(),
        ) {
            return Response::error("Open Serotine directly to use calling.", status);
        }
        let sockets: Vec<_> = self
            .state
            .get_websockets()
            .into_iter()
            .filter(alive)
            .collect();
        if sockets.len() >= socket::MAX_SOCKETS
            || sockets
                .iter()
                .filter(|ws| attached(ws).is_none_or(|s| s.public_key.is_none()))
                .count()
                >= socket::MAX_UNAUTHENTICATED
        {
            return Response::error("Calling is busy. Retry shortly.", 503);
        }
        let pair = WebSocketPair::new()?;
        let now = crate::now();
        pair.server
            .serialize_attachment(socket::State::new(origin, now))?;
        self.state.accept_web_socket(&pair.server);
        self.schedule(now + socket::AUTH_MS).await?;
        Response::from_websocket(pair.client)
    }
    async fn alarm(&self) -> Result<Response> {
        let now = crate::now();
        let mut next = None;
        let sockets = self.state.get_websockets();
        let mut closed = 0;
        self.diagnostic(json!({"metric":"serotine.call_socket_alarm","phase":"fired","now":now,"sockets":sockets.len()}));
        for ws in sockets {
            if !alive(&ws) {
                continue;
            }
            let Some(state) = attached(&ws) else {
                close(&ws, socket::Close::new(1008, "Invalid calling frame."));
                continue;
            };
            let deadline = state.deadline();
            if deadline <= now {
                close(&ws, socket::Close::new(4001, "Reconnect calling."));
                closed += 1;
            } else {
                next = Some(next.map_or(deadline, |n: i64| n.min(deadline)));
            }
        }
        if let Some(next) = next {
            // Re-arm directly inside the handler, matching the original hub.
            // The request coalescer must not suppress the next alarm based on
            // the storage view of the alarm currently being delivered.
            self.state
                .storage()
                .set_alarm(alarm_time(next.max(crate::now() + 1)))
                .await?;
        }
        self.diagnostic(json!({"metric":"serotine.call_socket_alarm","phase":"completed","now":now,"closed":closed,"next":next}));
        Response::empty()
    }
    async fn websocket_message(
        &self,
        ws: WebSocket,
        message: WebSocketIncomingMessage,
    ) -> Result<()> {
        if !alive(&ws) {
            return Ok(());
        }
        let WebSocketIncomingMessage::String(text) = message else {
            close(
                &ws,
                socket::Close::new(1003, "Only calling signaling is supported."),
            );
            return Ok(());
        };
        let Some(mut state) = attached(&ws) else {
            close(&ws, socket::Close::new(1008, "Invalid calling frame."));
            return Ok(());
        };
        let request = match state.begin(&text, crate::now()) {
            Ok(request) => request,
            Err(error) => {
                close(&ws, error);
                return Ok(());
            }
        };
        ws.serialize_attachment(&state)?;
        let Some(request) = request else {
            return Ok(());
        };
        // Each operation still verifies its signed proof and consumes a nonce.
        // Dropping a timed out future never confirms a mutation to the client.
        let operation = Box::pin(self.operation(&request));
        let timeout = Box::pin(Delay::from(Duration::from_secs(15)));
        let (status, body) = match select(operation, timeout).await {
            Either::Left((value, _)) => value,
            Either::Right(_) => unavailable(),
        };
        if !alive(&ws) {
            return Ok(());
        }
        // Reload attachment after awaits: another request/ACK may have changed it.
        let Some(mut current) = attached(&ws) else {
            return Ok(());
        };
        let siblings = if request.auth && status == 200 && body["success"] == true {
            self.state
                .get_websockets()
                .into_iter()
                .filter(|other| {
                    alive(other)
                        && attached(other)
                            .is_some_and(|s| s.public_key.as_deref() == body["publicKey"].as_str())
                })
                .count()
        } else {
            0
        };
        let reply = match current.finish(&request, status, body, crate::now(), siblings) {
            Ok(reply) => reply,
            Err(error) => {
                close(&ws, error);
                return Ok(());
            }
        };
        ws.serialize_attachment(&current)?;
        if ws.send_with_str(&reply.text).is_err() {
            close(&ws, socket::Close::new(1011, "Calling connection failed."));
            return Ok(());
        }
        if let Some(error) = reply.close {
            close(&ws, error);
        }
        self.wake(&reply.notify)?;
        self.schedule(crate::now() + 30_000).await
    }
    async fn websocket_close(
        &self,
        ws: WebSocket,
        code: usize,
        _reason: String,
        _was_clean: bool,
    ) -> Result<()> {
        let _ = ws.close(u16::try_from(code).ok(), Some(""));
        Ok(())
    }
    async fn websocket_error(&self, ws: WebSocket, _error: worker::Error) -> Result<()> {
        close(&ws, socket::Close::new(1011, "Calling connection failed."));
        Ok(())
    }
}
