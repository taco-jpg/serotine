use crate::{Endpoint, Role, tools};
use axum::{
    body::{Body, to_bytes},
    http::{HeaderMap, Method, Request, Response},
};
use serde_json::{Value, json};
use std::time::Duration;
use tokio::time::timeout;

type Reply = Response<Body>;
const CONTENT_POLICY: &str = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";
fn base(status: u16) -> axum::http::response::Builder {
    Response::builder()
        .status(status)
        .header("cache-control", "no-store")
        .header("x-content-type-options", "nosniff")
}
fn send(status: u16, value: Value) -> Reply {
    base(status)
        .header("content-type", "application/json")
        .body(Body::from(value.to_string()))
        .unwrap()
}
fn error(status: u16, message: &str) -> Reply {
    send(status, json!({"error":message}))
}
fn rpc_error(id: &Value, code: i32, message: &str) -> Reply {
    send(
        200,
        json!({"jsonrpc":"2.0","id":id,"error":{"code":code,"message":message}}),
    )
}
fn header<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut v = headers.get_all(name).iter();
    let first = v.next()?.to_str().ok()?;
    v.next().is_none().then_some(first)
}
fn bearer(headers: &HeaderMap) -> Option<&str> {
    let token = header(headers, "authorization")?.strip_prefix("Bearer ")?;
    let unpadded = token.trim_end_matches('=');
    ((1..=8192).contains(&unpadded.len())
        && unpadded
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"._~+/-".contains(&b)))
    .then_some(token)
}
fn object_or_empty(args: &Value) -> Value {
    if args.is_null() {
        json!({})
    } else {
        args.clone()
    }
}
fn valid_id(id: &Value) -> bool {
    id.is_string()
        || id
            .as_f64()
            .is_some_and(|f| f.fract() == 0. && f.abs() <= 9_007_199_254_740_991.)
}
impl Endpoint {
    fn unauthorized(&self, message: &str) -> Reply {
        let mut r = error(401, message);
        let metadata = format!(
            "Bearer resource_metadata=\"{}/.well-known/oauth-protected-resource/mcp\"",
            self.resource.origin
        );
        r.headers_mut()
            .insert("www-authenticate", metadata.parse().unwrap());
        r
    }

    pub(crate) async fn handle(&self, req: Request<Body>) -> Reply {
        let (parts, body) = req.into_parts();
        let uri = &parts.uri;
        if uri.scheme().is_some() || uri.authority().is_some() || uri.query().is_some() {
            return error(404, "Not found.");
        }
        let path = uri.path();
        if parts.method == Method::GET
            && matches!(
                path,
                "/.well-known/oauth-protected-resource/mcp"
                    | "/.well-known/oauth-protected-resource"
            )
        {
            return send(
                200,
                json!({"resource":self.resource.url,"authorization_servers":[self.resource.issuer],
                "scopes_supported":["serotine.agent","serotine.owner"],"bearer_methods_supported":["header"]}),
            );
        }
        let expected = match path {
            "/owner" | "/owner.js" | "/owner/api" => Role::Owner,
            "/mcp" => Role::Agent,
            _ => return error(404, "Not found."),
        };
        let h = &parts.headers;
        let same = header(h, "origin") == Some(self.resource.origin.as_str());
        if h.contains_key("origin") && !same {
            return error(403, "Origin denied.");
        }
        let Some(token) = bearer(h) else {
            return self.unauthorized("Authorization required.");
        };
        let Ok(_hold) = self.inflight.try_acquire() else {
            return error(429, "Endpoint busy.");
        };
        let Some(role) = self.auth.verify(token, &self.resource).await else {
            return self.unauthorized("Authorization denied.");
        };
        if role != expected {
            return error(
                403,
                if expected == Role::Owner {
                    "Owner access required."
                } else {
                    "Agent scope required."
                },
            );
        }
        if role == Role::Owner {
            if parts.method == Method::GET && matches!(path, "/owner" | "/owner.js") {
                let (kind, text) = if path == "/owner" {
                    (
                        "text/html; charset=utf-8",
                        include_str!("../../../hosted-bot/owner.html"),
                    )
                } else {
                    (
                        "application/javascript; charset=utf-8",
                        include_str!("../../../hosted-bot/owner.js"),
                    )
                };
                return base(200)
                    .header("content-type", kind)
                    .header("referrer-policy", "no-referrer")
                    .header("content-security-policy", CONTENT_POLICY)
                    .body(Body::from(text))
                    .unwrap();
            }
            if parts.method != Method::POST || path != "/owner/api" {
                return error(405, "Method unavailable.");
            }
            if !same {
                return error(403, "Origin denied.");
            }
        } else if parts.method != Method::POST {
            let mut reply = error(405, "Use POST.");
            reply.headers_mut().insert("allow", "POST".parse().unwrap());
            return reply;
        }
        if !header(h, "content-type")
            .and_then(|v| v.split(';').next())
            .is_some_and(|v| v.eq_ignore_ascii_case("application/json"))
        {
            return error(415, "JSON required.");
        }
        let Ok(Ok(bytes)) = timeout(Duration::from_secs(20), to_bytes(body, 32_768)).await else {
            return error(400, "Invalid request.");
        };
        let Ok(input) = serde_json::from_slice::<Value>(&bytes) else {
            return error(400, "Invalid request.");
        };
        if role == Role::Agent {
            return self.rpc(token, &input).await;
        }
        let name = input["name"].as_str().unwrap_or_default();
        let args = object_or_empty(&input["args"]);
        if !tools::valid(role, name, &args) {
            return error(400, "Invalid operation.");
        }
        match self.execute(role, token, name, &args).await {
            Some(v) => send(200, v),
            None => error(
                409,
                "Operation unavailable. Review current policy and connection.",
            ),
        }
    }
    async fn rpc(&self, token: &str, input: &Value) -> Reply {
        if input["jsonrpc"] != "2.0" || !input["method"].is_string() {
            return rpc_error(&Value::Null, -32600, "Invalid request.");
        }
        let method = input["method"].as_str().unwrap();
        if input.get("id").is_none() && method.starts_with("notifications/") {
            return base(202).body(Body::empty()).unwrap();
        }
        let id = &input["id"];
        if !valid_id(id) {
            return rpc_error(&Value::Null, -32600, "Invalid request ID.");
        }
        let ok = |result| send(200, json!({"jsonrpc":"2.0","id":id,"result":result}));
        let params = &input["params"];
        match method {
            "initialize" => {
                let version = params["protocolVersion"]
                    .as_str()
                    .filter(|s| matches!(*s, "2025-03-26" | "2025-06-18" | "2025-11-25"))
                    .unwrap_or("2025-11-25");
                ok(
                    json!({"protocolVersion":version,"capabilities":{"tools":{}},
                    "serverInfo":{"name":"serotine-managed-messenger","version":"0.1.0"}}),
                )
            }
            "ping" => ok(json!({})),
            "tools/list" => ok(json!({"tools":tools::agent_tools()})),
            "tools/call" => {
                let name = params["name"].as_str().unwrap_or_default();
                let args = object_or_empty(&params["arguments"]);
                if !tools::valid(Role::Agent, name, &args) {
                    return rpc_error(id, -32602, "Tool or arguments unavailable.");
                }
                match self.execute(Role::Agent, token, name, &args).await {
                    Some(value) => ok(
                        json!({"content":[{"type":"text","text":value.to_string()}],"structuredContent":value}),
                    ),
                    None => ok(
                        json!({"isError":true,"content":[{"type":"text","text":"Operation unavailable. Check current authorization, conversation eligibility, relay status and rate limits."}]}),
                    ),
                }
            }
            _ => rpc_error(id, -32601, "Method not found."),
        }
    }
}
