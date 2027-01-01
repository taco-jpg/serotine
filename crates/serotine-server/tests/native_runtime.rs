use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use serotine_core::{
    Config, auth,
    protocol::{self, RequestProof},
    storage::{Database, ObjectStore, Query},
};
use serotine_server::{
    Options, Runtime, app, now_ms,
    storage::{FilesystemObjects, SqliteDatabase},
};
use std::sync::Arc;
use tower::ServiceExt;

struct Identity {
    key: SigningKey,
    address: String,
}
impl Identity {
    fn new(byte: u8) -> Self {
        let key = SigningKey::from_slice(&[byte; 32]).unwrap();
        let address = hex::encode(key.verifying_key().to_encoded_point(false).as_bytes());
        Self { key, address }
    }
    fn sign(&self, text: &str) -> String {
        let signature: Signature = self.key.sign(text.as_bytes());
        hex::encode(signature.to_bytes())
    }
    fn proof(&self, action: &str, data: &Value) -> RequestProof {
        let mut proof = RequestProof {
            public_key: self.address.clone(),
            timestamp: now_ms(),
            nonce: uuid::Uuid::new_v4().to_string(),
            signature: String::new(),
        };
        proof.signature = self.sign(&protocol::request_text(action, data, &proof));
        proof
    }
    fn envelope(&self, version: u8, action: &str, data: Value) -> Value {
        let proof = self.proof(action, &data);
        json!({"version":version,"action":action,"data":data,"proof":proof})
    }
}
struct Harness {
    directory: tempfile::TempDir,
    router: Router,
}
impl Harness {
    fn options(path: &std::path::Path) -> Options {
        Options {
            listen: "127.0.0.1:3000".parse().unwrap(),
            database: path.join("relay.sqlite3"),
            objects: path.join("objects"),
            assets: path.join("dist"),
            public_origin: "http://localhost:3000".into(),
            config: Config {
                stun_urls: vec!["stun:stun.cloudflare.com:3478".into()],
                ..Config::default()
            },
            turn_key_id: None,
            turn_api_token: None,
        }
    }
    fn new() -> Self {
        let directory = tempfile::tempdir().unwrap();
        std::fs::create_dir(directory.path().join("dist")).unwrap();
        std::fs::write(
            directory.path().join("dist/index.html"),
            "<!doctype html><title>Serotine</title>",
        )
        .unwrap();
        let state = Arc::new(Runtime::open(Self::options(directory.path())).unwrap());
        let router = app(state.clone());
        Self { directory, router }
    }
    async fn send(&self, path: &str, value: Value) -> (StatusCode, Value) {
        let request = Request::builder()
            .method("POST")
            .uri(path)
            .header("origin", "http://localhost:3000")
            .header("content-type", "application/json")
            .body(Body::from(protocol::js_json(&value)))
            .unwrap();
        let response = self.router.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), 5 * 1024 * 1024)
            .await
            .unwrap();
        (status, serde_json::from_slice(&bytes).unwrap())
    }
    async fn action(
        &self,
        key: &Identity,
        path: &str,
        action: &str,
        data: Value,
    ) -> (StatusCode, Value) {
        self.send(
            path,
            key.envelope(if path == "/api/relay" { 2 } else { 1 }, action, data),
        )
        .await
    }
}
#[tokio::test]
async fn signed_event_survives_restart_and_replay_cannot_duplicate_it() {
    let h = Harness::new();
    let alice = Identity::new(11);
    let bob = Identity::new(12);
    let event = uuid::Uuid::new_v4().to_string();
    let ciphertext = "opaque ciphertext, not plaintext!".repeat(2);
    let data = json!({"id":event,"recipientPubKey":bob.address,"encryptedData":ciphertext});
    assert_eq!(
        h.action(&alice, "/api/relay", "event:send", data.clone())
            .await
            .1["success"],
        true
    );
    assert_eq!(
        h.action(&alice, "/api/relay", "event:send", data).await.1["success"],
        true
    );
    let request = bob.envelope(2, "event:sync", json!({}));
    let (status, feed) = h.send("/api/relay", request.clone()).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(feed["messages"].as_array().unwrap().len(), 1);
    assert_eq!(feed["messages"][0]["encryptedData"], ciphertext);
    assert_eq!(feed["hasMore"], false);
    let (status, replayed) = h.send("/api/relay", request).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(replayed["success"], false);
    assert!(replayed["error"].as_str().unwrap().contains("already used"));
    let reopened = Arc::new(Runtime::open(Harness::options(h.directory.path())).unwrap());
    let router = app(reopened);
    let request = Request::builder()
        .method("POST")
        .uri("/api/relay")
        .header("content-type", "application/json")
        .body(Body::from(protocol::js_json(&bob.envelope(
            2,
            "event:sync",
            json!({}),
        ))))
        .unwrap();
    let response = router.oneshot(request).await.unwrap();
    let value: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), 1024 * 1024).await.unwrap())
            .unwrap();
    assert_eq!(value["messages"][0]["id"], event);
    let sender = h
        .action(&alice, "/api/relay", "event:sync", json!({}))
        .await
        .1;
    assert_eq!(sender["messages"][0]["id"], event);
    assert_eq!(
        h.action(&bob, "/api/relay", "identity:retire", json!({}))
            .await
            .1["success"],
        true
    );
    assert_eq!(
        h.action(&bob, "/api/relay", "event:sync", json!({}))
            .await
            .1["success"],
        false
    );
}
#[tokio::test]
async fn retention_reopen_requires_both_contacts_and_rejects_old_scope_timestamps() {
    let h = Harness::new();
    let alice = Identity::new(13);
    let bob = Identity::new(14);
    let timestamp = now_ms();
    let scope = protocol::direct_retention(&alice.address, &bob.address, timestamp);
    let event = json!({"id":uuid::Uuid::new_v4().to_string(),"recipientPubKey":bob.address,"encryptedData":"x".repeat(40),"retention":scope});
    assert_eq!(
        h.action(&alice, "/api/relay", "event:send", event.clone())
            .await
            .1["success"],
        true
    );
    assert_eq!(
        h.action(
            &alice,
            "/api/retention",
            "retention:close",
            json!({"scope":scope})
        )
        .await
        .1["success"],
        true
    );
    assert_eq!(
        h.action(&bob, "/api/relay", "event:sync", json!({}))
            .await
            .1["messages"],
        json!([])
    );
    assert_eq!(
        h.action(
            &alice,
            "/api/retention",
            "retention:accept",
            json!({"scope":scope})
        )
        .await
        .1["pending"],
        true
    );
    assert_eq!(
        h.action(
            &bob,
            "/api/retention",
            "retention:accept",
            json!({"scope":scope})
        )
        .await
        .1["pending"],
        false
    );
    assert_eq!(
        h.action(&alice, "/api/relay", "event:send", event).await.1["success"],
        false
    );
    let fresh_scope = protocol::direct_retention(&alice.address, &bob.address, now_ms() + 1);
    assert_eq!(h.action(&alice,"/api/relay","event:send",json!({"id":uuid::Uuid::new_v4().to_string(),"recipientPubKey":bob.address,"encryptedData":"x".repeat(40),"retention":fresh_scope})).await.1["success"],true);
}
#[tokio::test]
async fn group_admission_requires_signed_acceptance_and_dissolution_is_terminal() {
    let h = Harness::new();
    let admin = Identity::new(15);
    let guest = Identity::new(16);
    let group = format!("group:{}", uuid::Uuid::new_v4());
    let base = json!({"groupId":group,"admin":admin.address});
    // Group HTTP action names omit the prefix used by their request signatures.
    let send = |identity: &Identity, action: &str, data: Value| {
        let proof = identity.proof(&format!("group:{action}"), &data);
        json!({"version":1,"action":action,"data":data,"proof":proof})
    };
    assert_eq!(
        h.send("/api/groups", send(&admin, "create", base.clone()))
            .await
            .1["success"],
        true
    );
    let created = now_ms();
    let mut invitation = json!({"id":uuid::Uuid::new_v4().to_string(),"groupId":group,"admin":admin.address,"invitee":guest.address,"createdAt":created,"expiresAt":created+60_000});
    invitation["signature"] = json!(admin.sign(&protocol::group_invitation_text(&invitation)));
    assert_eq!(
        h.send(
            "/api/groups",
            send(
                &admin,
                "invite",
                json!({"groupId":group,"admin":admin.address,"invitation":invitation})
            )
        )
        .await
        .1["success"],
        true
    );
    let accepted = now_ms();
    let mut acceptance = json!({"invitation":invitation,"acceptedAt":accepted});
    acceptance["signature"] = json!(guest.sign(&protocol::js_json(&json!([
        "serotine:group-acceptance:v1",
        protocol::group_invitation_text(&invitation),
        invitation["signature"],
        accepted
    ]))));
    let result = h
        .send(
            "/api/groups",
            send(
                &guest,
                "accept",
                json!({"groupId":group,"admin":admin.address,"acceptance":acceptance}),
            ),
        )
        .await;
    assert_eq!(result.0, StatusCode::OK);
    assert_eq!(result.1["state"]["invitations"][0]["status"], "accepted");
    assert_eq!(
        h.send("/api/groups", send(&admin, "dissolve", base.clone()))
            .await
            .1["state"]["terminal"],
        true
    );
    assert_eq!(
        h.send("/api/groups", send(&admin, "create", base)).await.0,
        StatusCode::CONFLICT
    );
}
#[test]
fn sqlite_batch_rolls_back_and_object_creation_is_immutable() {
    futures::executor::block_on(async {
        let db = SqliteDatabase::memory().unwrap();
        db.query("CREATE TABLE TestAtomic(id INTEGER PRIMARY KEY)", vec![])
            .await
            .unwrap();
        assert!(
            db.batch(vec![
                Query::new("INSERT INTO TestAtomic VALUES(1)", vec![]),
                Query::new("INSERT INTO DoesNotExist VALUES(2)", vec![])
            ])
            .await
            .is_err()
        );
        assert!(
            db.query("SELECT * FROM TestAtomic", vec![])
                .await
                .unwrap()
                .rows
                .is_empty()
        );
        let temp = tempfile::tempdir().unwrap();
        let objects = FilesystemObjects::new(temp.path()).unwrap();
        assert!(
            objects
                .put_if_absent("encrypted-files/v1/test/0", vec![1, 2, 3])
                .await
                .unwrap()
        );
        assert!(
            !objects
                .put_if_absent("encrypted-files/v1/test/0", vec![4, 5, 6])
                .await
                .unwrap()
        );
        assert_eq!(
            objects.get("encrypted-files/v1/test/0").await.unwrap(),
            Some(vec![1, 2, 3])
        );
        assert!(objects.put("../outside", vec![1]).await.is_err());
        assert!(objects.get("/etc/passwd").await.is_err());
        assert_eq!(
            objects
                .list("encrypted-files/", None, 2)
                .await
                .unwrap()
                .keys,
            vec!["encrypted-files/v1/test/0"]
        );
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink("/tmp", temp.path().join("link")).unwrap();
            assert!(objects.put("link/escape", vec![1]).await.is_err());
        }
    });
}
#[test]
fn real_webcrypto_request_vectors_verify_with_the_rust_adapter() {
    let vectors: Value =
        serde_json::from_str(include_str!("fixtures/webcrypto_requests.json")).unwrap();
    for vector in vectors.as_array().unwrap() {
        let proof: RequestProof = serde_json::from_value(vector["proof"].clone()).unwrap();
        let action = vector["action"].as_str().unwrap();
        assert_eq!(
            protocol::request_text(action, &vector["data"], &proof),
            vector["signedText"].as_str().unwrap()
        );
        assert!(auth::verify_request(action, &vector["data"], &proof, proof.timestamp).is_ok());
        let mut changed = vector["data"].clone();
        changed["changed"] = json!(true);
        assert!(auth::verify_request(action, &changed, &proof, proof.timestamp).is_err());
    }
}
#[tokio::test]
async fn api_origin_limits_and_spa_fallback_are_isolated() {
    let h = Harness::new();
    let key = Identity::new(19);
    let request = Request::builder()
        .method("POST")
        .uri("/api/relay")
        .header("origin", "https://elsewhere.example")
        .header("content-type", "application/json")
        .body(Body::from("{}"))
        .unwrap();
    assert_eq!(
        h.router.clone().oneshot(request).await.unwrap().status(),
        StatusCode::FORBIDDEN
    );
    let request = Request::builder()
        .method("POST")
        .uri("/api/calls")
        .header("content-type", "application/json")
        .header("content-length", 200_000)
        .body(Body::empty())
        .unwrap();
    assert_eq!(
        h.router.clone().oneshot(request).await.unwrap().status(),
        StatusCode::PAYLOAD_TOO_LARGE
    );
    for path in [
        format!("/chat/{}", key.address),
        format!("/chat/group%3A{}", uuid::Uuid::new_v4()),
        "/chat/communities?id=anything".into(),
    ] {
        let response = h
            .router
            .clone()
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert!(
            response.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
    }
    for path in [
        "/chat/not-a-valid-address",
        "/chat/group%3Anot-a-uuid",
        "/chat/unknown/child",
        "/no-such-page",
    ] {
        let response = h
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header("accept", "text/html,application/xhtml+xml;q=0.9")
                    .header("sec-fetch-mode", "navigate")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_eq!(response.headers()["cache-control"], "no-store");
        assert!(
            response.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("text/html")
        );
        assert_eq!(
            to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
            b"<!doctype html><title>Serotine</title>",
            "The invalid-address route must load the client error page."
        );
    }
    let response = h
        .router
        .clone()
        .oneshot(
            Request::builder()
                .method("HEAD")
                .uri("/chat/not-a-valid-address")
                .header("accept", "text/html")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    assert!(
        to_bytes(response.into_body(), 1024)
            .await
            .unwrap()
            .is_empty()
    );
    for path in ["/api/no-such-endpoint", "/api"] {
        let response = h
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .uri(path)
                    .header("accept", "text/html")
                    .header("sec-fetch-mode", "navigate")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert!(
            response.headers()["content-type"]
                .to_str()
                .unwrap()
                .starts_with("application/json")
        );
        let body: Value =
            serde_json::from_slice(&to_bytes(response.into_body(), 1024).await.unwrap()).unwrap();
        assert_eq!(body["success"], false);
    }
    for path in [
        "/missing.js",
        "/chat/missing.js",
        "/assets/missing.js",
        "/chat/not-an-address",
        "/../relay.sqlite3",
    ] {
        let response = h
            .router
            .clone()
            .oneshot(Request::builder().uri(path).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{path}");
        assert_ne!(
            to_bytes(response.into_body(), 1024).await.unwrap().as_ref(),
            b"<!doctype html><title>Serotine</title>",
            "A missing asset must not receive the client document: {path}"
        );
    }
    let call = h
        .action(
            &key,
            "/api/calls",
            "call:configuration",
            json!({"sessionId":uuid::Uuid::new_v4().to_string(),"policy":"all"}),
        )
        .await;
    assert_eq!(call.0, StatusCode::OK);
    assert_eq!(call.1["turnStatus"], "not-configured");
    assert!(call.1.get("_notify").is_none());
}
#[tokio::test]
async fn upload_header_is_authenticated_before_bounded_binary_stream() {
    use sha2::{Digest, Sha256};
    let h = Harness::new();
    let key = Identity::new(20);
    let upload = uuid::Uuid::new_v4().to_string();
    let bytes = vec![43u8; 21];
    let capability = "ab".repeat(32);
    let digest = |v: &[u8]| hex::encode(Sha256::digest(v));
    assert_eq!(h.action(&key,"/api/files","file:init",json!({"uploadId":upload,"size":5,"chunkCount":1,"accessHash":digest(capability.as_bytes())})).await.1["status"],"staged");
    let chunk = json!({"uploadId":upload,"index":0,"size":bytes.len(),"digest":digest(&bytes)});
    let valid = key.envelope(1, "file:chunk", chunk.clone());
    let mut invalid = valid.clone();
    invalid["proof"]["signature"] = json!("00".repeat(64));
    let request = |proof: Value, body: Vec<u8>| {
        Request::builder()
            .method("PUT")
            .uri("/api/files")
            .header("content-type", "application/octet-stream")
            .header("x-serotine-file-request", protocol::js_json(&proof))
            .body(Body::from(body))
            .unwrap()
    };
    assert_eq!(
        h.router
            .clone()
            .oneshot(request(invalid, vec![0; 22]))
            .await
            .unwrap()
            .status(),
        StatusCode::UNAUTHORIZED
    );
    assert_eq!(
        h.router
            .clone()
            .oneshot(request(valid, bytes.clone()))
            .await
            .unwrap()
            .status(),
        StatusCode::OK
    );
    assert_eq!(
        h.action(
            &key,
            "/api/files",
            "file:complete",
            json!({"uploadId":upload})
        )
        .await
        .1["status"],
        "ready"
    );
    assert_eq!(
        h.action(
            &key,
            "/api/files",
            "file:publish",
            json!({"uploadId":upload})
        )
        .await
        .1["status"],
        "published"
    );
    let body = key.envelope(
        1,
        "file:read",
        json!({"uploadId":upload,"index":0,"capability":capability}),
    );
    let request = Request::builder()
        .method("POST")
        .uri("/api/files")
        .header("content-type", "application/json")
        .body(Body::from(protocol::js_json(&body)))
        .unwrap();
    let response = h.router.clone().oneshot(request).await.unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    assert_eq!(response.headers()["x-serotine-file-digest"], digest(&bytes));
    assert_eq!(
        &to_bytes(response.into_body(), 100).await.unwrap()[..],
        bytes
    );
}
