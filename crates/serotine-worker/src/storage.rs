use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use serotine_core::{
    Error, Result, schema,
    storage::{Database, DbResult, ObjectPage, ObjectStore, Query},
};
use wasm_bindgen::JsValue;
use worker::{Bucket, D1Database, Env, Headers, Method, Request, RequestInit};

/// Callers only learn that storage is unavailable; the platform's own reason
/// goes to the server log, without anything that could be a value or a key.
pub fn unavailable(reason: impl std::fmt::Display) -> Error {
    worker::console_error!(
        "Relay storage failed: {}",
        serotine_core::storage::loggable(&reason.to_string())
    );
    Error::unavailable("Relay storage is temporarily unavailable.")
}
#[derive(Clone, Serialize, Deserialize)]
pub struct WireQuery {
    pub sql: String,
    pub values: Vec<Value>,
}
#[derive(Serialize, Deserialize)]
pub struct WireMeta {
    pub changes: u64,
}
#[derive(Serialize, Deserialize)]
pub struct WireResult {
    pub results: Vec<Value>,
    pub meta: WireMeta,
}
impl From<WireResult> for DbResult {
    fn from(v: WireResult) -> Self {
        Self {
            rows: v.results,
            changes: v.meta.changes,
        }
    }
}
pub fn values(params: Vec<Value>) -> Result<Vec<JsValue>> {
    params
        .into_iter()
        .map(|v| match v {
            Value::Null => Ok(JsValue::NULL),
            Value::String(s) => Ok(JsValue::from_str(&s)),
            Value::Number(n) => n
                .as_f64()
                .map(JsValue::from_f64)
                .ok_or_else(|| unavailable("number")),
            Value::Bool(b) => Ok(JsValue::from_f64(if b { 1.0 } else { 0.0 })),
            _ => Err(unavailable("binding")),
        })
        .collect()
}
pub async fn d1_query(db: &D1Database, sql: &str, params: Vec<Value>) -> Result<DbResult> {
    let result = db
        .prepare(sql)
        .bind(&values(params)?)
        .map_err(unavailable)?
        .all()
        .await
        .map_err(unavailable)?;
    if !result.success() {
        return Err(unavailable("query"));
    }
    Ok(DbResult {
        rows: result.results().map_err(unavailable)?,
        changes: result
            .meta()
            .map_err(unavailable)?
            .and_then(|m| m.changes)
            .unwrap_or(0) as u64,
    })
}
pub struct RoutedDb {
    pub env: Env,
}
impl RoutedDb {
    async fn realtime(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
        let namespace = self
            .env
            .durable_object("SEROTINE_REALTIME")
            .map_err(unavailable)?;
        let stub = namespace
            .id_from_name("relay-realtime-v1")
            .map_err(unavailable)?
            .get_stub()
            .map_err(unavailable)?;
        let wire: Vec<_> = queries
            .into_iter()
            .map(|q| WireQuery {
                sql: q.sql,
                values: q.params,
            })
            .collect();
        let mut init = RequestInit::new();
        init.with_method(Method::Post);
        let headers = Headers::new();
        headers
            .set("content-type", "application/json")
            .map_err(unavailable)?;
        init.with_headers(headers);
        init.with_body(Some(JsValue::from_str(
            &serde_json::to_string(&wire).map_err(unavailable)?,
        )));
        let request = Request::new_with_init("https://realtime.internal/query", &init)
            .map_err(unavailable)?;
        let mut response = stub
            .fetch_with_request(request)
            .await
            .map_err(unavailable)?;
        if response.status_code() != 200 {
            return Err(unavailable("realtime"));
        }
        let results: Vec<WireResult> = response.json().await.map_err(unavailable)?;
        Ok(results.into_iter().map(Into::into).collect())
    }
}
#[async_trait(?Send)]
impl Database for RoutedDb {
    async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult> {
        let db = self.env.d1("serotine_db").map_err(unavailable)?;
        if sql.contains("sqlite_master") {
            let mut first = d1_query(&db, sql, params.clone()).await?;
            let second = self.realtime(vec![Query::new(sql, params)]).await?;
            for result in second {
                first.rows.extend(result.rows);
            }
            return Ok(first);
        }
        if schema::realtime_query(sql) || schema::retirement_write(sql) {
            return self
                .realtime(vec![Query::new(sql, params)])
                .await?
                .into_iter()
                .next()
                .ok_or_else(|| unavailable("empty"));
        }
        d1_query(&db, sql, params).await
    }
    async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
        if queries.is_empty() {
            return Ok(vec![]);
        }
        if queries.iter().all(|q| schema::realtime_query(&q.sql)) {
            return self.realtime(queries).await;
        }
        if queries
            .iter()
            .all(|q| !schema::realtime_query(&q.sql) && !schema::retirement_write(&q.sql))
        {
            let db = self.env.d1("serotine_db").map_err(unavailable)?;
            let statements = queries
                .into_iter()
                .map(|q| {
                    db.prepare(&q.sql)
                        .bind(&values(q.params)?)
                        .map_err(unavailable)
                })
                .collect::<Result<Vec<_>>>()?;
            let results = db.batch(statements).await.map_err(unavailable)?;
            return results
                .into_iter()
                .map(|r| {
                    Ok(DbResult {
                        rows: r.results().map_err(unavailable)?,
                        changes: r
                            .meta()
                            .map_err(unavailable)?
                            .and_then(|m| m.changes)
                            .unwrap_or(0) as u64,
                    })
                })
                .collect();
        }
        if !queries
            .iter()
            .all(|q| q.sql.trim_start().starts_with("CREATE "))
        {
            return Err(unavailable("Cross-store transaction is not supported"));
        }
        let mut result = vec![];
        for q in queries {
            result.push(self.query(&q.sql, q.params).await?);
        }
        Ok(result)
    }
}
pub struct Objects(pub Bucket);
#[async_trait(?Send)]
impl ObjectStore for Objects {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> Result<()> {
        self.0
            .put(key, bytes)
            .execute()
            .await
            .map_err(unavailable)?
            .ok_or_else(|| unavailable("write"))?;
        Ok(())
    }
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> Result<bool> {
        self.0
            .put(key, bytes)
            .only_if(worker::Conditional {
                etag_does_not_match: Some("*".into()),
                ..Default::default()
            })
            .execute()
            .await
            .map(|o| o.is_some())
            .map_err(unavailable)
    }
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>> {
        let Some(object) = self.0.get(key).execute().await.map_err(unavailable)? else {
            return Ok(None);
        };
        if object.size() > 4 * 1024 * 1024 + 16 {
            return Err(unavailable("object too large"));
        }
        let bytes = object
            .body()
            .ok_or_else(|| unavailable("missing body"))?
            .bytes()
            .await
            .map_err(unavailable)?;
        Ok(Some(bytes))
    }
    async fn delete(&self, keys: Vec<String>) -> Result<()> {
        for batch in keys.chunks(100) {
            self.0
                .delete_multiple(batch.to_vec())
                .await
                .map_err(unavailable)?;
        }
        Ok(())
    }
    async fn list(&self, prefix: &str, cursor: Option<String>, limit: u32) -> Result<ObjectPage> {
        let mut request = self.0.list().prefix(prefix).limit(limit.min(1000));
        if let Some(c) = cursor {
            request = request.cursor(c);
        }
        let page = request.execute().await.map_err(unavailable)?;
        Ok(ObjectPage {
            keys: page.objects().iter().map(|o| o.key()).collect(),
            cursor: page.cursor(),
        })
    }
}
