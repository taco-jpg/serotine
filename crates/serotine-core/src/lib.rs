//! Runtime-independent implementation of the regular Serotine messenger relay.
//! Message plaintext and private identity keys remain on the user's device.
pub mod auth;
pub mod calls;
pub mod direct;
pub mod files;
pub mod groups;
pub mod http;
pub mod payloads;
pub mod protocol;
pub mod relay;
pub mod retention;
pub mod rooms;
pub mod schema;
pub mod socket;
pub mod storage;
pub mod summary;
pub mod v5;

use serde_json::{Value, json};
use storage::{Database, ObjectStore};
pub type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, Clone)]
pub struct Error {
    pub status: u16,
    pub message: String,
    pub code: Option<String>,
    pub retry_after_ms: Option<u64>,
}
impl Error {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
            code: None,
            retry_after_ms: None,
        }
    }
    pub fn bad(message: impl Into<String>) -> Self {
        Self::new(400, message)
    }
    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::new(503, message)
    }
    pub fn with_code(mut self, code: impl Into<String>) -> Self {
        self.code = Some(code.into());
        self
    }
    pub fn with_retry(mut self, milliseconds: u64) -> Self {
        self.retry_after_ms = Some(milliseconds);
        self
    }
    pub fn body(&self) -> Value {
        let mut value = json!({"success": false, "error": self.message});
        if let Some(code) = &self.code {
            value["code"] = json!(code);
        }
        if let Some(ms) = self.retry_after_ms {
            value["retryAfterMs"] = json!(ms);
        }
        value
    }
}
impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}
impl std::error::Error for Error {}

#[derive(Debug, Clone, Default)]
pub struct Config {
    pub v5_preview: bool,
    pub v5_migration: bool,
    pub v5_canary_hashes: Option<String>,
    pub v5_witness_keys: Option<String>,
    pub giphy_api_key: Option<String>,
    pub summary_enabled: bool,
    pub summary_model: Option<String>,
    pub stun_urls: Vec<String>,
}
pub struct Context<'a> {
    pub db: &'a dyn Database,
    pub objects: Option<&'a dyn ObjectStore>,
    pub now: i64,
    pub config: &'a Config,
    pub call_configuration: Option<&'a dyn calls::CallConfigurationProvider>,
    pub summary_provider: Option<&'a dyn summary::SummaryProvider>,
}
