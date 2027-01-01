use crate::Result;
use async_trait::async_trait;
use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DbResult {
    pub rows: Vec<Value>,
    pub changes: u64,
}
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Query {
    pub sql: String,
    pub params: Vec<Value>,
}
impl Query {
    pub fn new(sql: impl Into<String>, params: Vec<Value>) -> Self {
        Self {
            sql: sql.into(),
            params,
        }
    }
}
/// Batches commit atomically. Worker adapters retain the D1 / DO table split.
#[async_trait(?Send)]
pub trait Database {
    async fn query(&self, sql: &str, params: Vec<Value>) -> Result<DbResult>;
    async fn batch(&self, queries: Vec<Query>) -> Result<Vec<DbResult>>;
}
pub async fn first(db: &dyn Database, sql: &str, params: Vec<Value>) -> Result<Option<Value>> {
    Ok(db.query(sql, params).await?.rows.into_iter().next())
}
pub async fn rows(db: &dyn Database, sql: &str, params: Vec<Value>) -> Result<Vec<Value>> {
    Ok(db.query(sql, params).await?.rows)
}
pub async fn execute(db: &dyn Database, sql: &str, params: Vec<Value>) -> Result<u64> {
    Ok(db.query(sql, params).await?.changes)
}
#[derive(Debug, Clone, Default)]
pub struct ObjectPage {
    pub keys: Vec<String>,
    pub cursor: Option<String>,
}
/// Stores only encrypted objects. Individual objects obey bounded protocol sizes.
#[async_trait(?Send)]
pub trait ObjectStore {
    async fn put(&self, key: &str, bytes: Vec<u8>) -> Result<()>;
    /// Atomic creation; false means an existing object won.
    async fn put_if_absent(&self, key: &str, bytes: Vec<u8>) -> Result<bool>;
    async fn get(&self, key: &str) -> Result<Option<Vec<u8>>>;
    async fn delete(&self, keys: Vec<String>) -> Result<()>;
    async fn list(&self, prefix: &str, cursor: Option<String>, limit: u32) -> Result<ObjectPage>;
}

/// Keeps the plain words of a storage error and drops quoted text, numbers of
/// five digits or more, and anything long enough to be a key, token or payload.
pub fn loggable(reason: &str) -> String {
    let plain: String = reason
        .split(['"', '\'', '`'])
        .enumerate()
        .map(|(index, part)| if index % 2 == 0 { part } else { "…" })
        .collect();
    plain
        .split_whitespace()
        .map(|word| {
            let digits = word.chars().filter(char::is_ascii_digit).count();
            if word.len() > 40 || digits > 4 {
                "…"
            } else {
                word
            }
        })
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(300)
        .collect()
}

#[cfg(test)]
mod tests {
    use super::loggable;

    #[test]
    fn storage_errors_are_logged_without_values() {
        assert_eq!(
            loggable("D1_ERROR: database is locked: SQLITE_BUSY"),
            "D1_ERROR: database is locked: SQLITE_BUSY"
        );
        let key = format!("04{}", "ab".repeat(64));
        let logged = loggable(&format!(
            "invalid type: string \"private words\", key {key} at 1798799224119"
        ));
        assert!(
            !logged.contains("private")
                && !logged.contains(&key)
                && !logged.contains("1798799224119")
        );
        assert!(logged.starts_with("invalid type: string"));
    }
}
