//! Additive schema initialization. Existing identities, counters and history survive.
use crate::{
    Error, Result,
    storage::{Database, execute, rows},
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
    serde_json::from_str(include_str!("schema.json"))
        .map_err(|_| Error::unavailable("The relay schema is unavailable."))
}
pub async fn initialize(db: &dyn Database) -> Result<()> {
    let statements = statements()?;
    for sql in &statements {
        if sql.contains("idx_relay_event_retention") || sql.contains("retention_event_closed") {
            continue;
        }
        execute(db, sql, vec![]).await?;
    }
    for (column, kind) in [
        ("retentionScope", "TEXT"),
        ("retentionTimestamp", "INTEGER"),
    ] {
        let info = rows(db, "PRAGMA table_info(RelayEvent)", vec![]).await?;
        if !info.iter().any(|row| row["name"] == json!(column)) {
            let result = execute(
                db,
                &format!("ALTER TABLE RelayEvent ADD COLUMN {column} {kind}"),
                vec![],
            )
            .await;
            if let Err(error) = result {
                let info = rows(db, "PRAGMA table_info(RelayEvent)", vec![]).await?;
                if !info.iter().any(|row| row["name"] == json!(column)) {
                    return Err(error);
                }
            }
        }
    }
    for sql in &statements {
        if sql.contains("idx_relay_event_retention") || sql.contains("retention_event_closed") {
            execute(db, sql, vec![]).await?;
        }
    }
    Ok(())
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
