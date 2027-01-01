//! The existing realtime Durable Object and its resumable D1 cutover.
use crate::storage::{WireMeta, WireQuery, WireResult, d1_query, values};
use serde_json::{Value, json};
use serotine_core::schema;
use std::{cell::Cell, rc::Rc};
use worker::*;

fn sql(storage: &Storage, query: &str, params: Vec<Value>) -> Result<WireResult> {
    let cursor = storage.sql().exec_raw(
        query,
        Some(values(params).map_err(|e| Error::RustError(e.message))?),
    )?;
    let rows = cursor.to_array::<Value>()?;
    let operation = query
        .split_whitespace()
        .next()
        .unwrap_or("")
        .to_ascii_uppercase();
    let changes = if ["INSERT", "UPDATE", "DELETE"].contains(&operation.as_str()) {
        storage
            .sql()
            .exec("SELECT changes() AS n", None)?
            .to_array::<Value>()?
            .first()
            .and_then(|r| r["n"].as_u64())
            .unwrap_or(0)
    } else {
        0
    };
    Ok(WireResult {
        results: rows,
        meta: WireMeta { changes },
    })
}
async fn primary(db: &D1Database, query: &str, params: Vec<Value>) -> Result<Vec<Value>> {
    d1_query(db, query, params)
        .await
        .map(|r| r.rows)
        .map_err(|e| Error::RustError(e.message))
}
fn additive_create(source: &str) -> String {
    let upper = source.to_ascii_uppercase();
    for prefix in ["CREATE UNIQUE INDEX ", "CREATE INDEX ", "CREATE TABLE "] {
        if upper.starts_with(prefix) && !upper.starts_with(&format!("{prefix}IF NOT EXISTS ")) {
            return format!("{prefix}IF NOT EXISTS {}", &source[prefix.len()..]);
        }
    }
    source.to_string()
}
#[durable_object]
pub struct RelayRealtimeStore {
    state: State,
    env: Env,
    initialized: Rc<Cell<bool>>,
}
impl DurableObject for RelayRealtimeStore {
    fn new(state: State, env: Env) -> Self {
        Self {
            state,
            env,
            initialized: Rc::new(Cell::new(false)),
        }
    }
    async fn fetch(&self, mut request: Request) -> Result<Response> {
        if request.method() != Method::Post || request.path() != "/query" {
            return Response::error("Not found", 404);
        }
        let bytes = crate::bounded_body(&mut request, 1024 * 1024, 10_000).await;
        let queries: Vec<WireQuery> = match bytes.ok().and_then(|b| serde_json::from_slice(&b).ok())
        {
            Some(v) => v,
            None => return Response::error("Invalid internal query", 400),
        };
        if queries.len() > 64
            || queries.iter().any(|q| {
                !(schema::realtime_query(&q.sql)
                    || q.sql.contains("sqlite_master")
                    || schema::retirement_write(&q.sql))
            })
        {
            return Response::error("Invalid internal query", 400);
        }
        let storage = self.state.storage();
        let env = self.env.clone();
        let initialized = self.initialized.clone();
        let result = self
            .state
            .block_concurrency_while(async move {
                // Errors are returned as values: interrupted import resumes on retry.
                Ok(run(&storage, &env, &initialized, queries).await)
            })
            .await?;
        match result {
            Ok(value) => Response::from_json(&value),
            Err(reason) => {
                console_error!(
                    "Realtime storage failed: {}",
                    serotine_core::storage::loggable(&reason.to_string())
                );
                Response::error("Realtime storage unavailable", 503)
            }
        }
    }
}
async fn initialize(storage: &Storage, db: &D1Database, initialized: &Cell<bool>) -> Result<()> {
    if initialized.get() {
        return Ok(());
    }
    sql(
        storage,
        "CREATE TABLE IF NOT EXISTS _RelayImport(name TEXT PRIMARY KEY,cursor INTEGER NOT NULL,complete INTEGER NOT NULL)",
        vec![],
    )?;
    sql(
        storage,
        "CREATE TABLE IF NOT EXISTS RetiredIdentity(publicKey TEXT PRIMARY KEY,retiredAt INTEGER NOT NULL)",
        vec![],
    )?;
    let started = crate::now();
    let sources = primary(
        db,
        "SELECT name FROM sqlite_master WHERE type='table'",
        vec![],
    )
    .await?;
    let mut fences = vec![];
    for name in schema::REALTIME_TABLES {
        if sources.iter().any(|r| r["name"] == *name) {
            for operation in ["INSERT", "UPDATE", "DELETE"] {
                fences.push(db.prepare(format!("CREATE TRIGGER IF NOT EXISTS serotine_v2_fence_{name}_{} BEFORE {operation} ON {name} BEGIN SELECT RAISE(ABORT, 'Realtime storage moved; retry on the current Worker'); END",operation.to_ascii_lowercase())));
            }
        }
    }
    if !fences.is_empty() {
        db.batch(fences).await?;
    }
    for name in schema::REALTIME_TABLES
        .iter()
        .copied()
        .chain(std::iter::once("RetiredIdentity"))
    {
        let progress = sql(
            storage,
            "SELECT cursor,complete FROM _RelayImport WHERE name=?",
            vec![json!(name)],
        )?
        .results
        .into_iter()
        .next();
        if progress.as_ref().is_some_and(|r| r["complete"] == 1) {
            continue;
        }
        let source = primary(
            db,
            "SELECT sql FROM sqlite_master WHERE type='table' AND name=?",
            vec![json!(name)],
        )
        .await?
        .into_iter()
        .next();
        if let Some(source) = source {
            sql(
                storage,
                &additive_create(source["sql"].as_str().ok_or("Missing schema")?),
                vec![],
            )?;
            let mut cursor = progress
                .as_ref()
                .and_then(|r| r["cursor"].as_i64())
                .unwrap_or(0);
            loop {
                let page=primary(db,&format!("SELECT rowid AS _sourceRowid,* FROM {name} WHERE rowid>? ORDER BY rowid LIMIT 32"),vec![json!(cursor)]).await?;
                storage.transaction_sync(|| {
                    for row in &page {
                        let object=row.as_object().ok_or("Invalid source row")?;
                        let columns:Vec<_>=object.keys().filter(|k|k.as_str()!="_sourceRowid").collect();
                        let names=columns.iter().map(|s|format!("\"{}\"",s.replace('"',"\"\""))).collect::<Vec<_>>().join(",");
                        let placeholders=vec!["?";columns.len()].join(",");
                        let values=columns.iter().map(|k|object[*k].clone()).collect();
                        sql(storage,&format!("INSERT OR IGNORE INTO {name}({names}) VALUES({placeholders})"),values)?;
                        cursor=row["_sourceRowid"].as_i64().ok_or("Missing cursor")?;
                    }
                    sql(storage,"INSERT INTO _RelayImport VALUES(?,?,?) ON CONFLICT(name) DO UPDATE SET cursor=excluded.cursor,complete=excluded.complete",vec![json!(name),json!(cursor),json!(if page.len()<32 {1}else{0})])?;
                    Ok(())
                })?;
                if page.len() < 32 {
                    break;
                }
                if crate::now() - started > 15_000 {
                    return Err(Error::RustError(
                        "Realtime migration is continuing; retry".into(),
                    ));
                }
            }
            let indexes=primary(db,"SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL",vec![json!(name)]).await?;
            for index in indexes {
                sql(
                    storage,
                    &additive_create(index["sql"].as_str().ok_or("Missing index")?),
                    vec![],
                )?;
            }
        } else {
            sql(
                storage,
                "INSERT OR IGNORE INTO _RelayImport VALUES(?,0,1)",
                vec![json!(name)],
            )?;
        }
    }
    preserve_sequences(storage, db, &sources).await?;
    initialized.set(true);
    Ok(())
}
/// Deleted signal rows can leave a browser cursor beyond the largest surviving
/// row. Preserve SQLite's allocation counter as well as the rows themselves.
/// Separate checkpoints also repair objects imported by the previous runtime.
async fn preserve_sequences(storage: &Storage, db: &D1Database, sources: &[Value]) -> Result<()> {
    let has_sequence = sources.iter().any(|row| row["name"] == "sqlite_sequence");
    for name in ["CallSignal", "CallRoomSignal"] {
        let checkpoint = format!("sequence:{name}");
        if !sql(
            storage,
            "SELECT 1 FROM _RelayImport WHERE name=? AND complete=1",
            vec![json!(checkpoint)],
        )?
        .results
        .is_empty()
        {
            continue;
        }
        let high = if has_sequence && sources.iter().any(|row| row["name"] == name) {
            primary(
                db,
                "SELECT seq FROM sqlite_sequence WHERE name=?",
                vec![json!(name)],
            )
            .await?
            .first()
            .and_then(|row| row["seq"].as_i64())
            .unwrap_or(0)
        } else {
            0
        };
        // Fresh stores have no source counters or destination signal tables.
        // Only touch sqlite_sequence when a positive counter needs restoring.
        if high > 0 {
            let destination = sql(
                storage,
                "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sqlite_sequence',?)",
                vec![json!(name)],
            )?
            .results;
            if !destination.iter().any(|row| row["name"] == name)
                || !destination
                    .iter()
                    .any(|row| row["name"] == "sqlite_sequence")
            {
                return Err(Error::RustError(
                    "Signal sequence storage is unavailable".into(),
                ));
            }
        }
        storage.transaction_sync(|| {
            if high > 0 {
                sql(storage, "UPDATE sqlite_sequence SET seq=MAX(COALESCE(seq,0),?) WHERE name=?", vec![json!(high),json!(name)])?;
                sql(storage, "INSERT INTO sqlite_sequence(name,seq) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM sqlite_sequence WHERE name=?)", vec![json!(name),json!(high),json!(name)])?;
            }
            sql(storage, "INSERT INTO _RelayImport(name,cursor,complete) VALUES(?,?,1) ON CONFLICT(name) DO UPDATE SET cursor=excluded.cursor,complete=1", vec![json!(checkpoint),json!(high)])?;
            Ok(())
        })?;
    }
    Ok(())
}
async fn run(
    storage: &Storage,
    env: &Env,
    initialized: &Cell<bool>,
    queries: Vec<WireQuery>,
) -> Result<Vec<WireResult>> {
    let db = env.d1("serotine_db")?;
    initialize(storage, &db, initialized).await?;
    let started = crate::now();
    loop {
        let cursor = sql(
            storage,
            "SELECT cursor FROM _RelayImport WHERE name='RetiredIdentity'",
            vec![],
        )?
        .results
        .first()
        .and_then(|r| r["cursor"].as_i64())
        .unwrap_or(0);
        let retired=primary(&db,"SELECT rowid AS _sourceRowid,publicKey,retiredAt FROM RetiredIdentity WHERE rowid>? ORDER BY rowid LIMIT 256",vec![json!(cursor)]).await?;
        storage.transaction_sync(|| {
            for row in &retired {
                sql(
                    storage,
                    "INSERT OR IGNORE INTO RetiredIdentity VALUES(?,?)",
                    vec![row["publicKey"].clone(), row["retiredAt"].clone()],
                )?;
            }
            if let Some(last) = retired.last() {
                sql(
                    storage,
                    "UPDATE _RelayImport SET cursor=? WHERE name='RetiredIdentity'",
                    vec![last["_sourceRowid"].clone()],
                )?;
            }
            Ok(())
        })?;
        if retired.len() < 256 {
            break;
        }
        if crate::now() - started > 15_000 {
            return Err(Error::RustError(
                "Retirement synchronization is continuing; retry".into(),
            ));
        }
    }
    if let Some(query) = queries.iter().find(|q| schema::retirement_write(&q.sql)) {
        if queries.len() != 1 {
            return Err(Error::RustError(
                "Retirement must be a single operation".into(),
            ));
        }
        let result = d1_query(&db, &query.sql, query.values.clone())
            .await
            .map_err(|e| Error::RustError(e.message))?;
        sql(storage, &query.sql, query.values.clone())?;
        return Ok(vec![WireResult {
            results: vec![],
            meta: WireMeta {
                changes: result.changes,
            },
        }]);
    }
    storage.transaction_sync(|| {
        queries
            .into_iter()
            .map(|q| sql(storage, &q.sql, q.values))
            .collect()
    })
}
