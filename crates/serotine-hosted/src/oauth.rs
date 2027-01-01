use crate::{Role, Verifier};
use async_trait::async_trait;
use base64::{Engine, engine::general_purpose::STANDARD};
use reqwest::Client;
use serde_json::Value;
use std::{
    env,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use subtle::ConstantTimeEq;
use url::{Url, form_urlencoded};

fn https(value: &str) -> Option<Url> {
    let u = Url::parse(value).ok()?;
    (u.scheme() == "https"
        && u.host_str().is_some()
        && u.username().is_empty()
        && u.password().is_none()
        && u.fragment().is_none()
        && u.query().is_none()
        && !value.chars().any(|c| c.is_whitespace() || c.is_control()))
    .then_some(u)
}
pub struct Resource {
    pub(crate) url: String,
    pub(crate) origin: String,
    pub(crate) issuer: String,
    subject: String,
}
impl Resource {
    pub fn new(url: String, issuer: String, subject: String) -> Option<Self> {
        let u = https(&url)?;
        https(&issuer)?;
        let origin = u.origin().ascii_serialization();
        if url != format!("{origin}/mcp") || subject.trim().is_empty() {
            return None;
        }
        Some(Self {
            url,
            issuer,
            subject,
            origin,
        })
    }
    fn authorize(&self, claims: &Value, now: f64) -> Option<Role> {
        let subject = claims["sub"].as_str()?;
        let audience = match &claims["aud"] {
            Value::Array(a) => a.iter().any(|s| s == &self.url),
            s => s == &self.url,
        };
        if claims["active"] != true
            || !bool::from(subject.as_bytes().ct_eq(self.subject.as_bytes()))
            || claims["iss"] != self.issuer
            || !audience
            || claims["exp"].as_f64()? <= now
            || claims
                .get("nbf")
                .is_some_and(|v| v.as_f64().is_none_or(|t| t > now))
        {
            return None;
        }
        let scope = claims["scope"].as_str()?;
        let has = |name| {
            scope
                .split(|c: char| c.is_whitespace() || c == '\u{feff}')
                .any(|s| s == name)
        };
        match (has("serotine.agent"), has("serotine.owner")) {
            (true, false) => Some(Role::Agent),
            (false, true) => Some(Role::Owner),
            _ => None,
        }
    }
}
pub struct Introspector {
    client: Client,
    url: Url,
    authorization: reqwest::header::HeaderValue,
}
impl Introspector {
    pub fn configured() -> Option<Self> {
        let url = https(&env::var("SEROTINE_BOT_INTROSPECTION_URL").ok()?)?;
        let id = env::var("SEROTINE_BOT_INTROSPECTION_CLIENT").ok()?;
        let secret = env::var("SEROTINE_BOT_INTROSPECTION_SECRET").ok()?;
        if id.is_empty() || secret.is_empty() {
            return None;
        }
        let enc = |s: &str| form_urlencoded::byte_serialize(s.as_bytes()).collect::<String>();
        let pair = format!("{}:{}", enc(&id), enc(&secret));
        let mut authorization =
            reqwest::header::HeaderValue::from_str(&format!("Basic {}", STANDARD.encode(pair)))
                .ok()?;
        authorization.set_sensitive(true);
        let client = Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .https_only(true)
            .no_proxy()
            .timeout(Duration::from_secs(5))
            .build()
            .ok()?;
        Some(Self {
            client,
            url,
            authorization,
        })
    }
}
#[async_trait]
impl Verifier for Introspector {
    async fn verify(&self, token: &str, resource: &Resource) -> Option<Role> {
        let mut response = self
            .client
            .post(self.url.clone())
            .header("authorization", self.authorization.clone())
            .header("cache-control", "no-store")
            .header("accept", "application/json")
            .form(&[("token", token), ("token_type_hint", "access_token")])
            .send()
            .await
            .ok()?;
        if !response.status().is_success() {
            return None;
        }
        let mut bytes = Vec::new();
        while let Some(chunk) = response.chunk().await.ok()? {
            if bytes.len() + chunk.len() > 65_536 {
                return None;
            }
            bytes.extend_from_slice(&chunk)
        }
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_secs_f64();
        resource.authorize(&serde_json::from_slice(&bytes).ok()?, now)
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn oauth_roles_require_exact_claims() {
        let r = Resource::new(
            "https://bot.example.invalid/mcp".into(),
            "https://auth.example.invalid".into(),
            "verified-owner".into(),
        )
        .unwrap();
        let claims = json!({"active":true,"sub":r.subject,"iss":r.issuer,"aud":r.url,"exp":2000,"scope":"serotine.agent"});
        assert_eq!(r.authorize(&claims, 1.), Some(Role::Agent));
        assert_eq!(r.authorize(&claims, 2000.), None);
        for patch in [
            json!({"active":false}),
            json!({"sub":"other"}),
            json!({"iss":"other"}),
            json!({"aud":"other"}),
            json!({"exp":0}),
            json!({"nbf":9000}),
            json!({"scope":"serotine.agent serotine.owner"}),
            json!({"scope":"other"}),
            json!({"nbf":null}),
            json!({"exp":"2000"}),
        ] {
            let mut c = claims.clone();
            c.as_object_mut()
                .unwrap()
                .extend(patch.as_object().unwrap().clone());
            assert_eq!(r.authorize(&c, 1.), None)
        }
        let mut c = claims;
        c["aud"] = json!(["other", r.url]);
        c["scope"] = json!("openid serotine.owner");
        assert_eq!(r.authorize(&c, 1.), Some(Role::Owner));
    }
    #[test]
    fn fixed_https_resource() {
        for url in [
            "http://x/mcp",
            "https://x/mcp?next=1",
            "https://x/mcp#frag",
            "https://a@x/mcp",
            "https://x/abc/../mcp",
            "https://x/other",
        ] {
            assert!(
                Resource::new(url.into(), "https://issuer.invalid".into(), "a".into()).is_none()
            )
        }
    }
}
