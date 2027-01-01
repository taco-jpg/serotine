//! Provider adapters run only inside the native server's blocking worker pool.
//! Permanent TURN tokens are never returned to clients or included in logs.
use async_trait::async_trait;
use reqwest::{blocking::Client, redirect::Policy};
use serde_json::{Value, json};
use serotine_core::{
    Result,
    calls::{self, CallConfigurationProvider},
};
use std::{io::Read, time::Duration};

#[derive(Clone)]
pub struct TurnProvider {
    pub stun_urls: Vec<String>,
    pub key_id: Option<String>,
    pub api_token: Option<String>,
}
impl TurnProvider {
    fn fallback(&self, now: i64, status: &str) -> Value {
        calls::fallback_configuration(&self.stun_urls, now, status)
    }
    fn managed(&self, now: i64, key: &str, token: &str) -> Option<Value> {
        let client = Client::builder()
            .timeout(Duration::from_secs(8))
            .connect_timeout(Duration::from_secs(8))
            .redirect(Policy::none())
            .build()
            .ok()?;
        let response=client.post(format!("https://rtc.live.cloudflare.com/v1/turn/keys/{key}/credentials/generate-ice-servers"))
            .bearer_auth(token).header("cache-control","no-store").json(&json!({"ttl":3600})).send().ok()?;
        if !response.status().is_success() || response.content_length().is_some_and(|n| n > 16_384)
        {
            return None;
        }
        let mut bytes = Vec::new();
        response.take(16_385).read_to_end(&mut bytes).ok()?;
        if bytes.len() > 16_384 {
            return None;
        }
        let value: Value = serde_json::from_slice(&bytes).ok()?;
        let servers = value["iceServers"].as_array()?;
        let mut filtered = Vec::new();
        for server in servers {
            let mut server = server.clone();
            let urls = match &server["urls"] {
                Value::Array(a) => a.clone(),
                Value::String(s) => vec![json!(s)],
                _ => return None,
            };
            let urls: Vec<_> = urls
                .into_iter()
                .filter(|url| {
                    url.as_str()
                        .is_some_and(|s| !s.ends_with(":53") && !s.contains(":53?"))
                })
                .collect();
            if urls.is_empty() {
                continue;
            }
            server["urls"] = json!(urls);
            filtered.push(server);
        }
        let managed = calls::validate_ice_servers(&json!(filtered))?;
        let managed = managed.as_array()?;
        if !managed
            .iter()
            .any(|s| s["credential"].as_str().is_some_and(|v| !v.is_empty()))
        {
            return None;
        }
        let fallback = self.fallback(now, "not-configured");
        let mut combined = fallback["iceServers"].as_array()?.clone();
        combined.extend(managed.clone());
        let combined = calls::validate_ice_servers(&json!(combined))?;
        Some(
            json!({"iceServers":combined,"relayAvailable":true,"turnStatus":"ready","expiresAt":now+3_600_000-30_000}),
        )
    }
}
#[async_trait(?Send)]
impl CallConfigurationProvider for TurnProvider {
    async fn configuration(&self, now: i64) -> Result<Value> {
        if self.key_id.is_none() && self.api_token.is_none() {
            return Ok(self.fallback(now, "not-configured"));
        }
        let valid_key = self
            .key_id
            .as_deref()
            .filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()));
        let token = self.api_token.as_deref().filter(|s| !s.is_empty());
        let (Some(key), Some(token)) = (valid_key, token) else {
            return Ok(self.fallback(now, "unavailable"));
        };
        Ok(self
            .managed(now, key, token)
            .unwrap_or_else(|| self.fallback(now, "unavailable")))
    }
}
