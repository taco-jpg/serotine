//! Additive schema initialization. Existing identities, counters and history survive.
use crate::{
    Error, Result,
    storage::{Database, Query, execute, rows},
};
use serde_json::json;
pub const REALTIME_TABLES: &[&str] = &[
    "RequestNonce",
    "RelaySignal",
    "CallPresence",
    "CallSession",
    "CallSignal",
    "CallRoomAuthority",
    "CallRoomMember",
    "CallRoomSignal",
    "DirectSignal",
];
pub fn statements() -> Result<Vec<String>> {
    let mut schema: Vec<String> = serde_json::from_str(include_str!("schema.json"))
        .map_err(|_| Error::unavailable("The relay schema is unavailable."))?;
    schema.extend(
        concat!(
            include_str!("../../../migrations/0010_v5_staging.sql"),
            include_str!("../../../migrations/0011_v5_watch.sql")
        )
        .split(';')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_owned),
    );
    Ok(schema)
}
const RETENTION_COLUMNS: [(&str, &str); 2] = [
    ("retentionScope", "TEXT"),
    ("retentionTimestamp", "INTEGER"),
];
/// Runs before the first stored request of every new Worker isolate, where each
/// call crosses the network. Keep statements in batches, one per store.
pub async fn initialize(db: &dyn Database) -> Result<()> {
    let (retention, tables): (Vec<String>, Vec<String>) =
        statements()?.into_iter().partition(|sql| {
            sql.contains("idx_relay_event_retention") || sql.contains("retention_event_closed")
        });
    let (realtime, durable): (Vec<String>, Vec<String>) =
        tables.into_iter().partition(|sql| realtime_query(sql));
    for group in [durable, realtime] {
        create(db, group).await?;
    }
    let present = rows(db, "PRAGMA table_info(RelayEvent)", vec![]).await?;
    for (column, kind) in RETENTION_COLUMNS {
        if present.iter().any(|row| row["name"] == json!(column)) {
            continue;
        }
        let result = execute(
            db,
            &format!("ALTER TABLE RelayEvent ADD COLUMN {column} {kind}"),
            vec![],
        )
        .await;
        if let Err(error) = result {
            // Another isolate may have added it first.
            let info = rows(db, "PRAGMA table_info(RelayEvent)", vec![]).await?;
            if !info.iter().any(|row| row["name"] == json!(column)) {
                return Err(error);
            }
        }
    }
    create(db, retention).await
}
async fn create(db: &dyn Database, statements: Vec<String>) -> Result<()> {
    let queries = statements
        .into_iter()
        .map(|sql| Query::new(sql, vec![]))
        .collect();
    db.batch(queries).await.map(|_| ())
}
/// Internal routing of fixed SQL. Never exposed through a public query endpoint.
pub fn realtime_query(sql: &str) -> bool {
    sql.split(|c: char| !(c.is_ascii_alphanumeric() || c == '_'))
        .any(|token| {
            REALTIME_TABLES
                .iter()
                .any(|table| token.eq_ignore_ascii_case(table))
        })
}
pub fn retirement_write(sql: &str) -> bool {
    sql.trim_start()
        .to_ascii_uppercase()
        .starts_with("INSERT OR IGNORE INTO RETIREDIDENTITY")
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::storage::DbResult;
    use async_trait::async_trait;
    use futures::executor::block_on;
    use serde_json::Value;
    use std::cell::RefCell;

    #[derive(Default)]
    struct Recorder(RefCell<Vec<Vec<String>>>);
    #[async_trait(?Send)]
    impl Database for Recorder {
        async fn query(&self, sql: &str, _: Vec<Value>) -> Result<DbResult> {
            self.0.borrow_mut().push(vec![sql.into()]);
            let rows = RETENTION_COLUMNS
                .iter()
                .map(|(name, _)| json!({ "name": name }))
                .collect();
            Ok(DbResult { rows, changes: 0 })
        }
        async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>> {
            self.0
                .borrow_mut()
                .push(queries.into_iter().map(|q| q.sql).collect());
            Ok(vec![])
        }
    }

    #[test]
    fn an_existing_installation_is_checked_in_four_calls() {
        let db = Recorder::default();
        block_on(initialize(&db)).unwrap();
        let calls = db.0.into_inner();
        assert_eq!(calls.len(), 4);
        for call in &calls {
            // The realtime store accepts 64 statements, and no call may mix stores.
            assert!(call.len() <= 64);
            assert!(
                call.iter()
                    .all(|sql| realtime_query(sql) == realtime_query(&call[0]))
            );
        }
        let mut sent: Vec<_> = calls
            .concat()
            .into_iter()
            .filter(|sql| !sql.starts_with("PRAGMA"))
            .collect();
        let mut expected = statements().unwrap();
        sent.sort();
        expected.sort();
        assert_eq!(sent, expected);
    }
}
