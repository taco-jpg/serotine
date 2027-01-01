//! Loopback-only managed messaging endpoint. The OAuth credentials stay here.
//! The browser receives validated operations over a private pipe, never a token.
mod http;
mod oauth;
pub mod pipe;
mod tools;
use async_trait::async_trait;
use axum::body::Body;
use hyper::{server::conn::http1, service::service_fn};
use hyper_util::rt::{TokioIo, TokioTimer};
pub use oauth::{Introspector, Resource};
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::{convert::Infallible, sync::Arc, time::Duration};
use tokio::{
    net::TcpListener,
    sync::{Mutex, Semaphore},
    time::{MissedTickBehavior, interval},
};
pub use tools::address;

#[derive(Debug, PartialEq, Eq, Clone, Copy)]
pub enum Role {
    Agent,
    Owner,
}
#[async_trait]
pub trait Verifier: Send + Sync {
    async fn verify(&self, token: &str, resource: &Resource) -> Option<Role>;
}
#[async_trait]
pub trait Browser: Send + Sync {
    async fn request(&self, command: Value) -> Option<Value>;
}
pub struct Endpoint {
    resource: Resource,
    auth: Box<dyn Verifier>,
    browser: Arc<dyn Browser>,
    gate: Arc<Mutex<()>>,
    inflight: Semaphore,
    closing: AtomicBool,
}
impl Endpoint {
    pub fn new(
        resource: Resource,
        auth: impl Verifier + 'static,
        browser: Arc<dyn Browser>,
    ) -> Arc<Self> {
        Arc::new(Self {
            resource,
            auth: Box::new(auth),
            browser,
            gate: Arc::new(Mutex::new(())),
            inflight: Semaphore::new(8),
            closing: AtomicBool::new(false),
        })
    }
    async fn execute(&self, role: Role, token: &str, name: &str, args: &Value) -> Option<Value> {
        if !tools::valid(role, name, args) {
            return None;
        }
        let guard = self.gate.clone().lock_owned().await;
        if self.closing.load(Ordering::Acquire)
            || self.auth.verify(token, &self.resource).await? != role
        {
            return None;
        }
        // Keep the pipe locked through the browser response even if the HTTP
        // client disconnects. Never resubmit a command after an ambiguous write.
        let browser = self.browser.clone();
        let command = json!({"op":"call","name":name,"args":args});
        tokio::spawn(async move {
            let _guard = guard;
            browser.request(command).await
        })
        .await
        .ok()
        .flatten()
    }
    pub async fn shutdown(&self) -> Option<Value> {
        self.closing.store(true, Ordering::Release);
        let _guard = self.gate.lock().await;
        self.browser.request(json!({"op":"close"})).await
    }
    pub async fn poll(&self) {
        let mut timer = interval(Duration::from_secs(5));
        timer.set_missed_tick_behavior(MissedTickBehavior::Skip);
        timer.tick().await;
        loop {
            timer.tick().await;
            if let Ok(_guard) = self.gate.try_lock() {
                if self.closing.load(Ordering::Acquire) {
                    break;
                }
                self.browser.request(json!({"op":"tick"})).await;
            }
        }
    }
    pub async fn serve(self: Arc<Self>, listener: TcpListener) -> std::io::Result<()> {
        if !listener.local_addr()?.ip().is_loopback() {
            return Err(std::io::ErrorKind::PermissionDenied.into());
        }
        let connections = Arc::new(Semaphore::new(64));
        loop {
            let permit = connections.clone().acquire_owned().await.unwrap();
            let (stream, _) = listener.accept().await?;
            let endpoint = self.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let handler = service_fn(move |req: hyper::Request<hyper::body::Incoming>| {
                    let shared = endpoint.clone();
                    async move { Ok::<_, Infallible>(shared.handle(req.map(Body::new)).await) }
                });
                // One operation per connection. Match the prior header timeout
                // independently from the request-body and OAuth deadlines.
                let _ = http1::Builder::new()
                    .timer(TokioTimer::new())
                    .header_read_timeout(Duration::from_secs(10))
                    .keep_alive(false)
                    .max_buf_size(32768)
                    .serve_connection(TokioIo::new(stream), handler)
                    .await;
            });
        }
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering::SeqCst};
    struct Revoked(AtomicUsize);
    #[async_trait]
    impl Verifier for Revoked {
        async fn verify(&self, _: &str, _: &Resource) -> Option<Role> {
            (self.0.fetch_add(1, SeqCst) == 0).then_some(Role::Agent)
        }
    }
    struct Recorder(AtomicUsize);
    #[async_trait]
    impl Browser for Recorder {
        async fn request(&self, _: Value) -> Option<Value> {
            self.0.fetch_add(1, SeqCst);
            Some(json!({}))
        }
    }
    #[tokio::test]
    async fn revocation_before_execution_prevents_call() {
        let b = Arc::new(Recorder(AtomicUsize::new(0)));
        let r = Resource::new(
            "https://bot.invalid/mcp".into(),
            "https://iss.invalid".into(),
            "me".into(),
        )
        .unwrap();
        let s = Endpoint::new(r, Revoked(AtomicUsize::new(0)), b.clone());
        let req = hyper::Request::post("/mcp")
            .header("authorization", "Bearer test")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({"jsonrpc":"2.0","id":1,
                "method":"tools/call","params":{"name":"pending"}})
                .to_string(),
            ))
            .unwrap();
        let response = s.handle(req).await;
        assert_eq!(response.status(), 200);
        let body = axum::body::to_bytes(response.into_body(), 4096)
            .await
            .unwrap();
        assert_eq!(
            serde_json::from_slice::<Value>(&body).unwrap()["result"]["isError"],
            true
        );
        assert_eq!(b.0.load(SeqCst), 0)
    }
}
