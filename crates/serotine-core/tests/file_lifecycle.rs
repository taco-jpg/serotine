//! Exercise the ported SQL and signed browser protocol against real SQLite.
use async_trait::async_trait;
use futures::executor::block_on;
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use rusqlite::{
    Connection, params_from_iter,
    types::{Value as SqlValue, ValueRef},
};
use serde_json::{Value, json};
use serotine_core::{
    Config, Context, Error, Result,
    files::{self, FileResponse},
    protocol::{self, RequestProof},
    retention, schema,
    storage::{Database, DbResult, ObjectPage, ObjectStore, Query},
};
use std::{
    cell::{Cell, RefCell},
    collections::BTreeMap,
};

fn db_error(error: impl std::fmt::Display) -> Error {
    Error::unavailable(error.to_string())
}
fn run(connection: &Connection, sql: &str, params: Vec<Value>) -> Result<DbResult> {
    let params: Vec<SqlValue> = params
        .into_iter()
        .map(|value| match value {
            Value::Null => SqlValue::Null,
            Value::Bool(v) => SqlValue::Integer(i64::from(v)),
            Value::Number(v) => v
                .as_i64()
                .map(SqlValue::Integer)
                .unwrap_or_else(|| SqlValue::Real(v.as_f64().unwrap())),
            Value::String(v) => SqlValue::Text(v),
            value => SqlValue::Text(value.to_string()),
        })
        .collect();
    let mut statement = connection.prepare(sql).map_err(db_error)?;
    if statement.column_count() == 0 {
        return Ok(DbResult {
            rows: vec![],
            changes: statement
                .execute(params_from_iter(params))
                .map_err(db_error)? as u64,
        });
    }
    let names: Vec<String> = statement
        .column_names()
        .iter()
        .map(|v| (*v).to_owned())
        .collect();
    let mut cursor = statement
        .query(params_from_iter(params))
        .map_err(db_error)?;
    let mut result = Vec::new();
    while let Some(row) = cursor.next().map_err(db_error)? {
        let mut value = serde_json::Map::new();
        for (index, name) in names.iter().enumerate() {
            let item = match row.get_ref(index).map_err(db_error)? {
                ValueRef::Null => Value::Null,
                ValueRef::Integer(v) => json!(v),
                ValueRef::Real(v) => json!(v),
                ValueRef::Text(v) => json!(std::str::from_utf8(v).unwrap()),
                ValueRef::Blob(v) => json!(v),
            };
            value.insert(name.clone(), item);
        }
        result.push(Value::Object(value));
    }
    Ok(DbResult {
        rows: result,
        changes: 0,
    })
}
struct Sqlite(RefCell<Connection>);
#[async_trait(?Send)]
impl Database for Sqlite {
    async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult> {
        run(&self.0.borrow(), sql, params)
    }
    async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
        let mut connection = self.0.borrow_mut();
        let transaction = connection.transaction().map_err(db_error)?;
        let result = queries
            .into_iter()
            .map(|q| run(&transaction, &q.sql, q.params))
            .collect::<Result<Vec<_>>>()?;
        transaction.commit().map_err(db_error)?;
        Ok(result)
    }
}
#[derive(Default)]
struct Objects(RefCell<BTreeMap<String, Vec<u8>>>);
#[async_trait(?Send)]
impl ObjectStore for Objects {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> Result<()> {
        self.0.borrow_mut().insert(key.into(), bytes);
        Ok(())
    }
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> Result<bool> {
        use std::collections::btree_map::Entry;
        Ok(match self.0.borrow_mut().entry(key.into()) {
            Entry::Vacant(entry) => {
                entry.insert(bytes);
                true
            }
            Entry::Occupied(_) => false,
        })
    }
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        Ok(self.0.borrow().get(key).cloned())
    }
    async fn delete(&self, keys: Vec<String>) -> Result<()> {
        for key in keys {
            self.0.borrow_mut().remove(&key);
        }
        Ok(())
    }
    async fn list(&self, prefix: &str, _cursor: Option<String>, limit: u32) -> Result<ObjectPage> {
        Ok(ObjectPage {
            keys: self
                .0
                .borrow()
                .keys()
                .filter(|key| key.starts_with(prefix))
                .take(limit as usize)
                .cloned()
                .collect(),
            cursor: None,
        })
    }
}
const NOW: i64 = 1_800_000_000_000;
const UPLOAD: &str = "00000000-0000-4000-8000-000000000001";
const MESSAGE: &str = "00000000-0000-4000-8000-000000000002";
const CAPABILITY: &str = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
struct Identity {
    key: SigningKey,
    public: String,
    counter: Cell<u64>,
}
impl Identity {
    fn new(seed: u8) -> Self {
        let key = SigningKey::from_slice(&[seed; 32]).unwrap();
        Self {
            public: hex::encode(key.verifying_key().to_encoded_point(false).as_bytes()),
            key,
            counter: Cell::new(0),
        }
    }
    fn proof(&self, action: &str, data: &Value, now: i64) -> RequestProof {
        let count = self.counter.get() + 1;
        self.counter.set(count);
        let mut proof = RequestProof {
            public_key: self.public.clone(),
            timestamp: now,
            nonce: format!("10000000-0000-4000-8000-{count:012x}"),
            signature: String::new(),
        };
        let signature: Signature = self
            .key
            .sign(protocol::request_text(action, data, &proof).as_bytes());
        proof.signature = hex::encode(signature.to_bytes());
        proof
    }
}
struct Harness {
    db: Sqlite,
    objects: Objects,
    config: Config,
    alice: Identity,
    bob: Identity,
}
impl Harness {
    async fn new() -> Self {
        let instance = Self {
            db: Sqlite(RefCell::new(Connection::open_in_memory().unwrap())),
            objects: Objects::default(),
            config: Config::default(),
            alice: Identity::new(3),
            bob: Identity::new(4),
        };
        schema::initialize(&instance.db).await.unwrap();
        instance
    }
    fn ctx(&self, now: i64) -> Context<'_> {
        Context {
            db: &self.db,
            objects: Some(&self.objects),
            now,
            config: &self.config,
            call_configuration: None,
            summary_provider: None,
        }
    }
    async fn request(
        &self,
        identity: &Identity,
        action: &str,
        data: Value,
        now: i64,
    ) -> Result<FileResponse> {
        let proof = identity.proof(action, &data, now);
        files::handle_request(&self.ctx(now), action, &data, &proof).await
    }
    async fn init(&self) -> Result<FileResponse> {
        self.request(&self.alice,"file:init",json!({"uploadId":UPLOAD,"size":1,"chunkCount":1,"accessHash":files::digest(CAPABILITY.as_bytes())}),NOW).await
    }
    fn chunk_data(bytes: &[u8]) -> Value {
        json!({"uploadId":UPLOAD,"index":0,"size":bytes.len(),"digest":files::digest(bytes)})
    }
    async fn chunk(&self, bytes: Vec<u8>) -> Result<Value> {
        let data = Self::chunk_data(&bytes);
        let proof = self.alice.proof("file:chunk", &data, NOW);
        let auth = files::prepare_chunk(&self.ctx(NOW), &data, &proof).await?;
        files::commit_chunk(&self.ctx(NOW), auth, bytes).await
    }
    async fn publish(&self) -> Vec<u8> {
        self.init().await.unwrap();
        let bytes = vec![42; 17];
        self.chunk(bytes.clone()).await.unwrap();
        self.request(
            &self.alice,
            "file:complete",
            json!({"uploadId":UPLOAD}),
            NOW,
        )
        .await
        .unwrap();
        self.request(&self.alice, "file:publish", json!({"uploadId":UPLOAD}), NOW)
            .await
            .unwrap();
        bytes
    }
    fn manifest(bytes: &[u8]) -> String {
        files::digest(protocol::js_json(&json!([files::digest(bytes)])).as_bytes())
    }
}
fn json_result(response: FileResponse) -> Value {
    match response {
        FileResponse::Json(value) => value,
        _ => panic!("expected JSON"),
    }
}

#[test]
fn lifecycle_keeps_encrypted_bytes_and_published_capabilities_available() {
    block_on(async {
        let h = Harness::new().await;
        assert_eq!(json_result(h.init().await.unwrap())["status"], "staged");
        assert_eq!(
            h.request(&h.alice, "file:complete", json!({"uploadId":UPLOAD}), NOW)
                .await
                .unwrap_err()
                .status,
            409
        );
        let bytes = vec![42; 17];
        h.chunk(bytes.clone()).await.unwrap();
        assert_eq!(
            json_result(
                h.request(&h.alice, "file:complete", json!({"uploadId":UPLOAD}), NOW)
                    .await
                    .unwrap()
            )["status"],
            "ready"
        );
        assert_eq!(
            json_result(
                h.request(&h.alice, "file:publish", json!({"uploadId":UPLOAD}), NOW)
                    .await
                    .unwrap()
            )["status"],
            "published"
        );
        assert_eq!(
            h.request(
                &h.bob,
                "file:read",
                json!({"uploadId":UPLOAD,"index":0,"capability":"a".repeat(64)}),
                NOW
            )
            .await
            .unwrap_err()
            .status,
            404
        );
        match h
            .request(
                &h.bob,
                "file:read",
                json!({"uploadId":UPLOAD,"index":0,"capability":CAPABILITY}),
                NOW,
            )
            .await
            .unwrap()
        {
            FileResponse::Bytes {
                bytes: actual,
                digest,
            } => {
                assert_eq!(actual, bytes);
                assert_eq!(digest, files::digest(&bytes));
            }
            _ => panic!("expected ciphertext"),
        }
        assert_eq!(
            json_result(
                h.request(&h.alice, "file:delete", json!({"uploadId":UPLOAD}), NOW)
                    .await
                    .unwrap()
            )["status"],
            "published"
        );
        assert_eq!(h.objects.0.borrow().len(), 1);
    })
}

#[test]
fn signed_metadata_is_consumed_once_and_owner_is_required() {
    block_on(async {
        let h = Harness::new().await;
        let data = json!({"uploadId":UPLOAD,"size":1,"chunkCount":1,"accessHash":files::digest(CAPABILITY.as_bytes())});
        let proof = h.alice.proof("file:init", &data, NOW);
        files::handle_request(&h.ctx(NOW), "file:init", &data, &proof)
            .await
            .unwrap();
        assert_eq!(
            files::handle_request(&h.ctx(NOW), "file:init", &data, &proof)
                .await
                .unwrap_err()
                .status,
            409
        );
        assert_eq!(
            h.request(&h.bob, "file:delete", json!({"uploadId":UPLOAD}), NOW)
                .await
                .unwrap_err()
                .status,
            404
        );
        assert_eq!(
            h.request(&h.bob, "file:init", data, NOW)
                .await
                .unwrap_err()
                .status,
            409
        );
    })
}

#[test]
fn chunk_integrity_and_immutable_retries_preserve_the_first_bytes() {
    block_on(async {
        let h = Harness::new().await;
        h.init().await.unwrap();
        let original = vec![42; 17];
        let data = Harness::chunk_data(&original);
        let proof = h.alice.proof("file:chunk", &data, NOW);
        let auth = files::prepare_chunk(&h.ctx(NOW), &data, &proof)
            .await
            .unwrap();
        assert_eq!(
            files::commit_chunk(&h.ctx(NOW), auth, vec![17; 17])
                .await
                .unwrap_err()
                .status,
            400
        );
        assert!(h.objects.0.borrow().is_empty());
        h.chunk(original.clone()).await.unwrap();
        h.chunk(original.clone()).await.unwrap();
        assert_eq!(h.chunk(vec![17; 17]).await.unwrap_err().status, 409);
        assert_eq!(h.objects.0.borrow().values().next(), Some(&original));
        // An object written before a lost metadata response also remains immutable.
        h.db.query(
            "DELETE FROM FileUploadChunk WHERE uploadId=?",
            vec![json!(UPLOAD)],
        )
        .await
        .unwrap();
        assert_eq!(h.chunk(vec![17; 17]).await.unwrap_err().status, 409);
        h.chunk(original.clone()).await.unwrap();
        assert_eq!(h.objects.0.borrow().values().next(), Some(&original));
    })
}

#[test]
fn cancelled_or_expired_prepared_chunks_cannot_revive_uploads() {
    block_on(async {
        let h = Harness::new().await;
        h.init().await.unwrap();
        let bytes = vec![42; 17];
        let data = Harness::chunk_data(&bytes);
        let auth =
            files::prepare_chunk(&h.ctx(NOW), &data, &h.alice.proof("file:chunk", &data, NOW))
                .await
                .unwrap();
        assert_eq!(auth.expected_length(), 17);
        h.request(&h.alice, "file:delete", json!({"uploadId":UPLOAD}), NOW)
            .await
            .unwrap();
        assert_eq!(
            files::commit_chunk(&h.ctx(NOW), auth, bytes.clone())
                .await
                .unwrap_err()
                .status,
            410
        );
        assert!(h.objects.0.borrow().is_empty());
        assert!(h.init().await.is_err());
        let other = Harness::new().await;
        other.init().await.unwrap();
        let auth = files::prepare_chunk(
            &other.ctx(NOW),
            &data,
            &other.alice.proof("file:chunk", &data, NOW),
        )
        .await
        .unwrap();
        assert_eq!(
            files::commit_chunk(
                &other.ctx(NOW + files::FILE_UPLOAD_STAGING_TTL_MS),
                auth,
                bytes
            )
            .await
            .unwrap_err()
            .status,
            410
        );
        assert!(other.objects.0.borrow().is_empty());
    })
}

#[test]
fn direct_delivery_reclaims_objects_only_after_every_intended_receipt() {
    block_on(async {
        let h = Harness::new().await;
        let bytes = h.publish().await;
        let manifest = Harness::manifest(&bytes);
        let delivery = json!({"uploadId":UPLOAD,"messageId":MESSAGE,"manifestHash":manifest,"recipients":[h.alice.public,h.bob.public],"scope":protocol::direct_retention(&h.alice.public,&h.bob.public,NOW)});
        let receipt = json_result(
            h.request(&h.alice, "file:delivery", delivery, NOW)
                .await
                .unwrap(),
        );
        assert_eq!(receipt["expiresAt"], NOW + 7 * 86_400_000);
        let received = json!({"uploadId":UPLOAD,"messageId":MESSAGE,"manifestHash":manifest,"capability":CAPABILITY});
        let outsider = Identity::new(5);
        assert_eq!(
            h.request(&outsider, "file:received", received.clone(), NOW)
                .await
                .unwrap_err()
                .status,
            403
        );
        h.request(&h.bob, "file:received", received.clone(), NOW)
            .await
            .unwrap();
        h.request(&h.bob, "file:received", received.clone(), NOW)
            .await
            .unwrap();
        assert_eq!(h.objects.0.borrow().len(), 1);
        h.request(&h.alice, "file:received", received.clone(), NOW)
            .await
            .unwrap();
        assert!(h.objects.0.borrow().is_empty());
        h.request(&h.bob, "file:received", received, NOW)
            .await
            .unwrap();
        assert_eq!(
            h.request(
                &h.bob,
                "file:read",
                json!({"uploadId":UPLOAD,"index":0,"capability":CAPABILITY}),
                NOW
            )
            .await
            .unwrap_err()
            .status,
            410
        );
        let reserved =
            h.db.query(
                "SELECT reservedBytes FROM FileUpload WHERE uploadId=?",
                vec![json!(UPLOAD)],
            )
            .await
            .unwrap();
        assert_eq!(reserved.rows[0]["reservedBytes"], 0);
    })
}

#[test]
fn closed_scope_disables_reads_and_physically_reclaims_attachment() {
    block_on(async {
        let h = Harness::new().await;
        let bytes = h.publish().await;
        let scope = protocol::direct_retention(&h.alice.public, &h.bob.public, NOW);
        let scope_id = protocol::retention_scope_id(&scope);
        h.request(&h.alice,"file:delivery",json!({"uploadId":UPLOAD,"messageId":MESSAGE,"manifestHash":Harness::manifest(&bytes),"recipients":[h.bob.public],"scope":scope}),NOW).await.unwrap();
        retention::close(&h.ctx(NOW), &scope_id, None)
            .await
            .unwrap();
        assert_eq!(
            h.request(
                &h.bob,
                "file:read",
                json!({"uploadId":UPLOAD,"index":0,"capability":CAPABILITY}),
                NOW
            )
            .await
            .unwrap_err()
            .status,
            410
        );
        files::purge_scope_attachments(&h.ctx(NOW), &scope_id)
            .await
            .unwrap();
        assert!(h.objects.0.borrow().is_empty());
        assert_eq!(
            h.db.query(
                "SELECT status FROM FileUpload WHERE uploadId=?",
                vec![json!(UPLOAD)]
            )
            .await
            .unwrap()
            .rows[0]["status"],
            "deleted"
        );
    })
}

#[test]
fn quota_is_reserved_atomically_and_expired_uploads_release_it_after_deletion() {
    block_on(async {
        let h = Harness::new().await;
        h.db.query("INSERT INTO FileUpload(uploadId,owner,size,chunkCount,accessHash,status,createdAt,expiresAt,reservedBytes) VALUES(?,?,?,?,?,'staged',?,?,?)",
        vec![json!(MESSAGE),json!(h.alice.public),json!(1),json!(1),json!("0".repeat(64)),json!(NOW),json!(NOW+1),json!(files::FILE_UPLOAD_OWNER_QUOTA_BYTES)]).await.unwrap();
        assert_eq!(
            h.init().await.unwrap_err().code.as_deref(),
            Some("file-quota")
        );
        h.objects
            .put(&format!("encrypted-files/v1/{MESSAGE}/0"), vec![7; 17])
            .await
            .unwrap();
        assert_eq!(files::cleanup(&h.ctx(NOW + 1), 2).await.unwrap(), 1);
        assert!(h.objects.0.borrow().is_empty());
        h.request(&h.alice,"file:init",json!({"uploadId":UPLOAD,"size":1,"chunkCount":1,"accessHash":files::digest(CAPABILITY.as_bytes())}),NOW+1).await.unwrap();
    })
}

#[test]
fn community_delivery_keeps_server_copy_until_retention_expiry() {
    block_on(async {
        let h = Harness::new().await;
        let bytes = h.publish().await;
        let manifest = Harness::manifest(&bytes);
        h.request(&h.alice,"file:delivery",json!({"uploadId":UPLOAD,"messageId":MESSAGE,"manifestHash":manifest,"recipients":[h.bob.public],"scope":{"kind":"community","founder":h.alice.public,"key":MESSAGE,"timestamp":NOW}}),NOW).await.unwrap();
        h.request(&h.bob,"file:received",json!({"uploadId":UPLOAD,"messageId":MESSAGE,"manifestHash":manifest,"capability":CAPABILITY}),NOW).await.unwrap();
        assert_eq!(h.objects.0.borrow().len(), 1);
        files::cleanup(&h.ctx(NOW + files::FILE_UPLOAD_RETENTION_TTL_MS), 4)
            .await
            .unwrap();
        assert!(h.objects.0.borrow().is_empty());
    })
}

#[test]
fn http_transport_preserves_binary_digest_and_authenticates_before_upload_body() {
    block_on(async {
        use serotine_core::http::{self, RequestMeta};
        let h = Harness::new().await;
        h.init().await.unwrap();
        let bytes = vec![42; 17];
        let data = Harness::chunk_data(&bytes);
        let proof = h.alice.proof("file:chunk", &data, NOW);
        let header = protocol::js_json(
            &json!({"version":1,"action":"file:chunk","data":data,"proof":proof}),
        );
        let meta = RequestMeta {
            method: "PUT".into(),
            path: "/api/files".into(),
            origin: "https://serotine.test".into(),
            headers: BTreeMap::from([
                ("content-type".into(), "application/octet-stream".into()),
                ("origin".into(), "https://serotine.test".into()),
                ("x-serotine-file-request".into(), header),
            ]),
        };
        let authorized = http::prepare_upload(&h.ctx(NOW), &meta).await.unwrap();
        assert_eq!(authorized.expected_length(), bytes.len());
        assert_eq!(
            http::complete_upload(&h.ctx(NOW), authorized, bytes.clone())
                .await
                .status,
            200
        );
        assert_eq!(
            http::prepare_upload(&h.ctx(NOW), &meta)
                .await
                .unwrap_err()
                .status,
            409
        );
        h.request(&h.alice, "file:complete", json!({"uploadId":UPLOAD}), NOW)
            .await
            .unwrap();
        h.request(&h.alice, "file:publish", json!({"uploadId":UPLOAD}), NOW)
            .await
            .unwrap();
        let data = json!({"uploadId":UPLOAD,"index":0,"capability":CAPABILITY});
        let proof = h.bob.proof("file:read", &data, NOW);
        let body =
            protocol::js_json(&json!({"version":1,"action":"file:read","data":data,"proof":proof}));
        let mut meta = RequestMeta {
            method: "POST".into(),
            path: "/api/files".into(),
            origin: "https://serotine.test".into(),
            headers: BTreeMap::from([
                ("content-type".into(), "application/json".into()),
                ("origin".into(), "https://serotine.test".into()),
            ]),
        };
        let response = http::handle(&h.ctx(NOW), &meta, body.as_bytes()).await;
        assert_eq!(response.status, 200);
        assert_eq!(response.body, bytes);
        assert_eq!(
            response.headers.get("x-serotine-file-digest"),
            Some(&files::digest(&bytes))
        );
        assert_eq!(
            response
                .headers
                .get("content-disposition")
                .map(String::as_str),
            Some("attachment")
        );
        assert_eq!(
            response.headers.get("content-length").map(String::as_str),
            Some("17")
        );
        meta.headers
            .insert("origin".into(), "https://elsewhere.test".into());
        assert_eq!(
            http::handle(&h.ctx(NOW), &meta, body.as_bytes())
                .await
                .status,
            403
        );
    });
}
