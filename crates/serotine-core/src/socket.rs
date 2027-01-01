//! Hibernation-safe WebSocket signaling state; no media or private keys.
use crate::{calls::strv, protocol};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
pub const PATH: &str = "/api/calls/socket";
pub const REQUEST_BYTES: usize = 192 * 1024;
pub const RESPONSE_BYTES: usize = 8 * 1024 * 1024;
pub const PENDING_LIMIT: usize = 32;
pub const AUTH_MS: i64 = 10_000;
pub const IDLE_MS: i64 = 90_000;
pub const LIFETIME_MS: i64 = 60 * 60_000;
pub const MAX_SOCKETS: usize = 1024;
pub const MAX_UNAUTHENTICATED: usize = 64;
pub const MAX_IDENTITY_SOCKETS: usize = 16;
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Close {
    pub code: u16,
    pub reason: &'static str,
}
impl Close {
    pub fn new(code: u16, reason: &'static str) -> Self {
        Self { code, reason }
    }
}
#[derive(Debug, Clone)]
pub struct Request {
    pub id: String,
    pub auth: bool,
    pub body: Value,
}
#[derive(Debug, Clone)]
pub enum Frame {
    Ack(String),
    Request(Request),
}
#[derive(Debug)]
pub struct Reply {
    pub text: String,
    pub notify: Vec<String>,
    pub close: Option<Close>,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unacked {
    pub id: String,
    pub bytes: usize,
    pub sent_at: i64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct State {
    pub origin: String,
    pub created_at: i64,
    pub last_seen: i64,
    pub public_key: Option<String>,
    pub session_id: Option<String>,
    pub authenticating: bool,
    pub window_start: i64,
    pub requests: u32,
    pub frames: u32,
    pub pending: Vec<String>,
    pub unacked: Vec<Unacked>,
    pub changed: bool,
}
pub fn is_action(action: &str) -> bool {
    matches!(
        action,
        "call:socket"
            | "call:heartbeat"
            | "call:capability"
            | "call:configuration"
            | "call:invite"
            | "call:claim"
            | "call:send"
            | "call:poll"
            | "call:finish"
            | "room:status"
            | "room:join"
            | "room:heartbeat"
            | "room:send"
            | "room:poll"
            | "room:leave"
    )
}
pub fn is_mutation(action: &str) -> bool {
    matches!(
        action,
        "call:invite"
            | "call:claim"
            | "call:send"
            | "call:finish"
            | "room:join"
            | "room:send"
            | "room:leave"
    )
}
fn request_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}
pub fn parse(text: &str) -> Option<Frame> {
    if text.len() > REQUEST_BYTES {
        return None;
    }
    let frame: Value = serde_json::from_str(text).ok()?;
    let id = strv(&frame["id"]);
    if !request_id(id) {
        return None;
    }
    if frame["type"] == "ack" {
        return protocol::exact(&frame, &["type", "id"], &[]).then(|| Frame::Ack(id.to_owned()));
    }
    if !protocol::exact(&frame, &["type", "id", "body"], &[])
        || !matches!(strv(&frame["type"]), "auth" | "request")
    {
        return None;
    }
    let body = &frame["body"];
    if !protocol::exact(body, &["version", "action", "data", "proof"], &[])
        || body["version"] != 1
        || !is_action(strv(&body["action"]))
        || !body["data"].is_object()
        || !protocol::id(strv(&body["data"]["sessionId"]))
        || !body["proof"].is_object()
        || !protocol::public_key(strv(&body["proof"]["publicKey"]))
    {
        return None;
    }
    let auth = frame["type"] == "auth";
    if auth != (body["action"] == "call:socket") {
        return None;
    }
    Some(Frame::Request(Request {
        id: id.to_owned(),
        auth,
        body: body.clone(),
    }))
}
impl State {
    pub fn new(origin: String, now: i64) -> Self {
        Self {
            origin,
            created_at: now,
            last_seen: now,
            public_key: None,
            session_id: None,
            authenticating: false,
            window_start: now,
            requests: 0,
            frames: 0,
            pending: vec![],
            unacked: vec![],
            changed: false,
        }
    }
    pub fn deadline(&self) -> i64 {
        let limit = if self.public_key.is_some() {
            self.last_seen.saturating_add(IDLE_MS)
        } else {
            self.created_at.saturating_add(AUTH_MS)
        };
        self.unacked
            .iter()
            .map(|v| v.sent_at.saturating_add(30_000))
            .fold(
                limit.min(self.created_at.saturating_add(LIFETIME_MS)),
                i64::min,
            )
    }
    pub fn begin(&mut self, text: &str, now: i64) -> Result<Option<Request>, Close> {
        let frame = parse(text).ok_or_else(|| Close::new(1008, "Invalid calling frame."))?;
        if now >= self.created_at.saturating_add(LIFETIME_MS)
            || now >= self.last_seen.saturating_add(IDLE_MS)
            || self.public_key.is_none() && now >= self.created_at.saturating_add(AUTH_MS)
        {
            return Err(Close::new(4001, "Reconnect calling."));
        }
        if now - self.window_start >= 60_000 {
            self.window_start = now;
            self.requests = 0;
            self.frames = 0;
        }
        self.frames = self.frames.saturating_add(1);
        if self.frames > 1200 {
            return Err(Close::new(4008, "Too many calling frames."));
        }
        self.last_seen = now;
        let request = match frame {
            Frame::Ack(id) => {
                self.unacked.retain(|entry| entry.id != id);
                return Ok(None);
            }
            Frame::Request(request) => request,
        };
        self.requests = self.requests.saturating_add(1);
        if self.requests > 600
            || self.pending.len() >= PENDING_LIMIT
            || self.pending.contains(&request.id)
            || self.unacked.iter().any(|v| v.id == request.id)
        {
            return Err(Close::new(4008, "Too many calling requests."));
        }
        if request.auth {
            if self.public_key.is_some() || self.authenticating {
                return Err(Close::new(
                    1008,
                    "Calling connection is already authenticated.",
                ));
            }
            self.authenticating = true;
        } else if self.public_key.as_deref() != Some(strv(&request.body["proof"]["publicKey"]))
            || self.session_id.as_deref() != Some(strv(&request.body["data"]["sessionId"]))
        {
            return Err(Close::new(1008, "Calling identity or device changed."));
        }
        self.pending.push(request.id.clone());
        self.changed = false;
        Ok(Some(request))
    }
    pub fn finish(
        &mut self,
        request: &Request,
        status: u16,
        mut body: Value,
        now: i64,
        identity_socket_count: usize,
    ) -> Result<Reply, Close> {
        self.pending.retain(|id| id != &request.id);
        if !body.is_object() {
            return Err(Close::new(1011, "Calling connection failed."));
        }
        let success = status == 200 && body["success"] == true;
        if request.auth && success {
            if body["publicKey"] != request.body["proof"]["publicKey"]
                || body["sessionId"] != request.body["data"]["sessionId"]
            {
                return Err(Close::new(1008, "Calling identity could not be verified."));
            }
            if identity_socket_count >= MAX_IDENTITY_SOCKETS {
                return Err(Close::new(4008, "Too many calling devices are open."));
            }
            self.public_key = Some(strv(&body["publicKey"]).to_owned());
            self.session_id = Some(strv(&body["sessionId"]).to_owned());
        }
        let notify = if success && is_mutation(strv(&request.body["action"])) {
            body["_notify"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|v| {
                    v.as_str()
                        .filter(|p| protocol::public_key(p))
                        .map(str::to_owned)
                })
                .take(16)
                .collect()
        } else {
            vec![]
        };
        body.as_object_mut().unwrap().shift_remove("_notify");
        let text = protocol::js_json(
            &json!({"type":"response","id":request.id,"status":status,"body":body}),
        );
        let bytes = text.len();
        if bytes > RESPONSE_BYTES
            || self.unacked.len() >= PENDING_LIMIT
            || self
                .unacked
                .iter()
                .map(|v| v.bytes)
                .sum::<usize>()
                .saturating_add(bytes)
                > RESPONSE_BYTES
        {
            return Err(Close::new(4008, "Calling client is too slow. Reconnect."));
        }
        self.unacked.push(Unacked {
            id: request.id.clone(),
            bytes,
            sent_at: now,
        });
        let close =
            (request.auth && !success).then(|| Close::new(4003, "Calling authentication failed."));
        Ok(Reply {
            text,
            notify,
            close,
        })
    }
    pub fn mark_changed(&mut self) -> bool {
        if self.public_key.is_none() || self.changed {
            return false;
        }
        self.changed = true;
        true
    }
}
/// Adapters pass a parsed URL's exact origin and hostname. Untrusted forwarded
/// headers must not substitute for the ingress origin.
#[allow(
    clippy::too_many_arguments,
    reason = "Explicit transport fields keep the shared native/Worker boundary independent of runtime URL and header types"
)]
pub fn upgrade_error(
    method: &str,
    path: &str,
    query: Option<&str>,
    scheme: &str,
    hostname: &str,
    origin: &str,
    request_origin: Option<&str>,
    fetch_site: Option<&str>,
    upgrade: Option<&str>,
) -> Option<u16> {
    if method != "GET" || path != PATH || query.is_some_and(|q| !q.is_empty()) {
        return Some(400);
    }
    let local = matches!(hostname, "localhost" | "127.0.0.1" | "[::1]" | "::1");
    if scheme != "https" && !(scheme == "http" && local)
        || request_origin != Some(origin)
        || fetch_site.is_some_and(|s| !matches!(s, "same-origin" | "none"))
    {
        return Some(403);
    }
    if !upgrade.is_some_and(|v| v.eq_ignore_ascii_case("websocket")) {
        return Some(426);
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    fn auth(id: &str) -> String {
        let key = format!("04{}", "ab".repeat(64));
        protocol::js_json(
            &json!({"type":"auth","id":id,"body":{"version":1,"action":"call:socket","data":{"sessionId":"b630d7a5-4b80-4a90-8299-83e90d0226ae"},"proof":{"publicKey":key}}}),
        )
    }
    #[test]
    fn connection_requires_authentication_and_bound_identity() {
        let mut state = State::new("https://example.org".into(), 1000);
        let request = state.begin(&auth("a"), 1001).unwrap().unwrap();
        assert_eq!(state.begin(&auth("b"), 1002).unwrap_err().code, 1008);
        let response = json!({"success":true,"publicKey":request.body["proof"]["publicKey"],"sessionId":request.body["data"]["sessionId"]});
        let reply = state.finish(&request, 200, response, 1003, 0).unwrap();
        assert!(reply.close.is_none());
        assert!(state.public_key.is_some());
        assert_eq!(state.begin(&auth("a"), 1004).unwrap_err().code, 4008);
        assert!(
            state
                .begin(r#"{"type":"ack","id":"a"}"#, 1005)
                .unwrap()
                .is_none()
        );
        assert!(state.unacked.is_empty());
    }
    #[test]
    fn authentication_deadline_and_response_ack_deadline_are_enforced() {
        let mut state = State::new("https://example.org".into(), 1000);
        assert_eq!(state.deadline(), 11000);
        assert_eq!(state.begin(&auth("a"), 11000).unwrap_err().code, 4001);
        state.public_key = Some("key".into());
        state.unacked.push(Unacked {
            id: "a".into(),
            bytes: 5,
            sent_at: 2000,
        });
        assert_eq!(state.deadline(), 32000);
    }
    #[test]
    fn wakeups_are_coalesced_and_attachments_roundtrip() {
        let mut state = State::new("https://example.org".into(), 1000);
        assert!(!state.mark_changed());
        state.public_key = Some("key".into());
        assert!(state.mark_changed());
        assert!(!state.mark_changed());
        let copy: State = serde_json::from_str(&serde_json::to_string(&state).unwrap()).unwrap();
        assert_eq!(copy.origin, state.origin);
        assert!(copy.changed);
    }
    #[test]
    fn upgrade_is_same_origin_and_tls_only() {
        assert_eq!(
            upgrade_error(
                "GET",
                PATH,
                None,
                "https",
                "example.org",
                "https://example.org",
                Some("https://example.org"),
                Some("same-origin"),
                Some("websocket")
            ),
            None
        );
        assert_eq!(
            upgrade_error(
                "GET",
                PATH,
                None,
                "http",
                "example.org",
                "http://example.org",
                Some("http://example.org"),
                None,
                Some("websocket")
            ),
            Some(403)
        );
        assert_eq!(
            upgrade_error(
                "GET",
                PATH,
                None,
                "https",
                "example.org",
                "https://example.org",
                Some("https://other.org"),
                None,
                Some("websocket")
            ),
            Some(403)
        );
    }
}
