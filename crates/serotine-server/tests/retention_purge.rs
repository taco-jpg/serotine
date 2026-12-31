//! SIP-15: exercise the shared Rust retention core with synthetic data,
//! the native storage adapters and D1's per-statement binding limit.
use async_trait::async_trait;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::{Value, json};
use serotine_core::{
    Config, Context, Error, Result, payloads,
    protocol::{self, RequestProof},
    retention, schema,
    storage::{Database, DbResult, ObjectPage, ObjectStore, Query},
};
use serotine_server::storage::{FilesystemObjects, SqliteDatabase};
use std::cell::Cell;

const NOW: i64 = 1_800_000_000_000;
const DAY: i64 = 86_400_000;
const INSERT_EVENT: &str = "INSERT INTO RelayEvent(id,senderPubKey,recipientPubKey,encryptedData,payloadBytes,createdAt,expiresAt,retentionScope,retentionTimestamp) VALUES(?,?,?,?,?,?,?,?,?)";

struct D1Bounded(SqliteDatabase);

#[async_trait(?Send)]
impl Database for D1Bounded {
    async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult> {
        assert!(params.len() <= 100, "D1 binding limit exceeded");
        self.0.query(sql, params).await
    }

    async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
        assert!(queries.iter().all(|query| query.params.len() <= 100));
        self.0.batch(queries).await
    }
}

struct FaultObjects {
    inner: FilesystemObjects,
    fail_next_delete: Cell<bool>,
}

#[async_trait(?Send)]
impl ObjectStore for FaultObjects {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> Result<()> {
        self.inner.put(key, bytes).await
    }

    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> Result<bool> {
        self.inner.put_if_absent(key, bytes).await
    }

    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        self.inner.get(key).await
    }

    async fn delete(&self, keys: Vec<String>) -> Result<()> {
        if self.fail_next_delete.replace(false) {
            return Err(Error::unavailable("Synthetic object deletion failure"));
        }
        self.inner.delete(keys).await
    }

    async fn list(&self, prefix: &str, cursor: Option<String>, limit: u32) -> Result<ObjectPage> {
        self.inner.list(prefix, cursor, limit).await
    }
}

fn public(key: &SigningKey) -> String {
    hex::encode(key.verifying_key().to_encoded_point(false).as_bytes())
}

async fn signed_close(ctx: &Context<'_>, key: &SigningKey, scope: &Value) -> Result<Value> {
    let action = "retention:close";
    let data = json!({"scope": scope});
    let mut proof = RequestProof {
        public_key: public(key),
        timestamp: ctx.now,
        nonce: uuid::Uuid::new_v4().to_string(),
        signature: String::new(),
    };
    let signature: Signature = key.sign(protocol::request_text(action, &data, &proof).as_bytes());
    proof.signature = hex::encode(signature.to_bytes());
    retention::handle(ctx, action, &data, &proof).await
}

async fn seed_event(
    ctx: &Context<'_>,
    scope_id: &str,
    sender: &str,
    recipient: &str,
    index: usize,
) {
    let text = format!("synthetic opaque ciphertext {index}");
    let reference = payloads::store(ctx, &text, Some((scope_id, ctx.now)))
        .await
        .unwrap();
    ctx.db
        .query(
            INSERT_EVENT,
            vec![
                json!(format!("synthetic-event-{index}")),
                json!(sender),
                json!(recipient),
                json!(reference),
                json!(text.len()),
                json!(ctx.now),
                json!(ctx.now + 7 * DAY),
                json!(scope_id),
                json!(ctx.now),
            ],
        )
        .await
        .unwrap();
}

async fn count(db: &dyn Database, sql: &str, params: Vec<Value>) -> i64 {
    db.query(sql, params).await.unwrap().rows[0]["n"]
        .as_i64()
        .unwrap()
}

#[tokio::test]
async fn large_purge_retries_within_d1_limit_and_preserves_other_scopes() {
    let directory = tempfile::tempdir().unwrap();
    let db = D1Bounded(SqliteDatabase::memory().unwrap());
    schema::initialize(&db).await.unwrap();
    let objects = FaultObjects {
        inner: FilesystemObjects::new(directory.path()).unwrap(),
        fail_next_delete: Cell::new(false),
    };
    let config = Config::default();
    let ctx = |now| Context {
        db: &db,
        objects: Some(&objects),
        now,
        config: &config,
        call_configuration: None,
        summary_provider: None,
    };
    let alice = SigningKey::from_slice(&[13; 32]).unwrap();
    let bob = SigningKey::from_slice(&[14; 32]).unwrap();
    let other = SigningKey::from_slice(&[15; 32]).unwrap();
    let a = public(&alice);
    let b = public(&bob);
    let c = public(&other);
    let closed = protocol::direct_retention(&a, &b, NOW);
    let live = protocol::direct_retention(&a, &c, NOW);
    let closed_id = retention::register(&ctx(NOW), &closed, &a, Some(&b))
        .await
        .unwrap();
    let live_id = retention::register(&ctx(NOW), &live, &a, Some(&c))
        .await
        .unwrap();

    // Seed through the real payload writer and schema, without the HTTP
    // rate limiter. Include identical ciphertext in an unrelated scope.
    for index in 0..260 {
        let (sender, recipient) = if index % 2 == 0 { (&a, &b) } else { (&b, &a) };
        seed_event(&ctx(NOW), &closed_id, sender, recipient, index).await;
    }
    seed_event(&ctx(NOW), &live_id, &a, &c, 0).await;
    let live_prefix = format!("relay-payloads/scoped-v1/{live_id}/");
    let original_live = objects.list(&live_prefix, None, 1000).await.unwrap().keys;
    assert_eq!(original_live.len(), 1);
    assert_eq!(objects.list("", None, 1000).await.unwrap().keys.len(), 261);

    assert_eq!(
        signed_close(&ctx(NOW + 1), &other, &closed)
            .await
            .unwrap_err()
            .status,
        403
    );
    assert_eq!(
        count(&db, "SELECT COUNT(*) AS n FROM RelayEvent", vec![]).await,
        261
    );

    objects.fail_next_delete.set(true);
    assert_eq!(
        signed_close(&ctx(NOW + 1), &bob, &closed)
            .await
            .unwrap_err()
            .status,
        503
    );
    assert!(
        retention::assert_open(&ctx(NOW + 1), &closed_id, NOW)
            .await
            .is_err()
    );
    assert!(
        db.query(
            INSERT_EVENT,
            vec![
                json!("late-event"),
                json!(a),
                json!(b),
                json!("opaque"),
                json!(6),
                json!(NOW),
                json!(NOW + DAY),
                json!(closed_id),
                json!(NOW),
            ],
        )
        .await
        .is_err(),
        "the D1 trigger rejects a late insert after terminal closure"
    );
    assert_eq!(objects.list("", None, 1000).await.unwrap().keys.len(), 261);

    let first = signed_close(&ctx(NOW + 1), &bob, &closed).await.unwrap();
    assert_eq!(first["removed"], 4);
    assert_eq!(first["pending"], true);
    let second = signed_close(&ctx(NOW + 1), &alice, &closed).await.unwrap();
    assert_eq!(second["removed"], 0);
    assert_eq!(second["pending"], false);
    let repeat = signed_close(&ctx(NOW + 1), &bob, &closed).await.unwrap();
    assert_eq!(repeat["removed"], 0);
    assert_eq!(repeat["pending"], false);
    assert_eq!(
        objects.list("", None, 1000).await.unwrap().keys,
        original_live
    );
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) AS n FROM RelayEvent WHERE retentionScope = ?",
            vec![json!(live_id)]
        )
        .await,
        1
    );

    // Both scheduled-maintenance branches must handle more than 100
    // object keys: a deferred retry, followed by expired metadata deletion.
    let retry_at = NOW + 1 + 5 * 60_000;
    retention::maintain(&ctx(retry_at)).await.unwrap();
    retention::maintain(&ctx(retry_at)).await.unwrap();
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) AS n FROM RetentionObject WHERE scopeId = ? AND cleanupAt = ?",
            vec![json!(closed_id), json!(retry_at + DAY)]
        )
        .await,
        260
    );
    let expiry = NOW + 9 * DAY;
    payloads::store(
        &ctx(expiry),
        "fresh unrelated ciphertext",
        Some((&live_id, expiry)),
    )
    .await
    .unwrap();
    retention::maintain(&ctx(expiry)).await.unwrap();
    retention::maintain(&ctx(expiry)).await.unwrap();
    assert_eq!(
        count(&db, "SELECT COUNT(*) AS n FROM RetentionObject", vec![]).await,
        1
    );
    assert_eq!(objects.list("", None, 1000).await.unwrap().keys.len(), 1);
    assert_eq!(
        count(
            &db,
            "SELECT COUNT(*) AS n FROM RetentionScope WHERE scopeId = ? AND closedAt > 0",
            vec![json!(closed_id)]
        )
        .await,
        1
    );
}
