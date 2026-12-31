use async_trait::async_trait;
use futures::{
    StreamExt,
    future::{Either, select},
};
use serde::Serialize;
use serde_json::{Value, json};
use serotine_core::{Error, Result, calls, summary};
use std::time::Duration;
use wasm_bindgen::{JsCast, JsValue};
use worker::{
    AbortController, CacheMode, Delay, Env, Fetch, Headers, Method, Request, RequestInit,
    RequestRedirect,
};

pub struct TurnProvider {
    pub env: Env,
}
#[async_trait(?Send)]
impl calls::CallConfigurationProvider for TurnProvider {
    async fn configuration(&self, now: i64) -> Result<Value> {
        let config = crate::config(&self.env);
        let id = crate::variable(&self.env, "CALL_TURN_KEY_ID");
        let token = crate::variable(&self.env, "CALL_TURN_API_TOKEN");
        let status = if id.is_none() && token.is_none() {
            "not-configured"
        } else {
            "unavailable"
        };
        let fallback = calls::fallback_configuration(&config.stun_urls, now, status);
        let Some(id) = id.filter(|s| s.len() == 32 && s.bytes().all(|b| b.is_ascii_hexdigit()))
        else {
            return Ok(fallback);
        };
        let Some(token) = token.filter(|s| !s.is_empty()) else {
            return Ok(fallback);
        };
        let controller = AbortController::default();
        let signal = controller.signal();
        let operation = async {
            let mut init = RequestInit::new();
            init.with_method(Method::Post)
                .with_redirect(RequestRedirect::Error)
                .with_cache(CacheMode::NoStore);
            let headers = Headers::new();
            headers.set("content-type", "application/json")?;
            headers.set("authorization", &format!("Bearer {token}"))?;
            init.with_headers(headers)
                .with_body(Some(JsValue::from_str(r#"{"ttl":3600}"#)));
            let request = Request::new_with_init(
                &format!(
                    "https://rtc.live.cloudflare.com/v1/turn/keys/{id}/credentials/generate-ice-servers"
                ),
                &init,
            )?;
            let mut response = Fetch::Request(request).send_with_signal(&signal).await?;
            if !(200..300).contains(&response.status_code()) {
                return Err(worker::Error::RustError("TURN unavailable".into()));
            }
            let mut stream = response.stream()?;
            let mut bytes = Vec::new();
            while let Some(part) = stream.next().await {
                let part = part?;
                if bytes.len() + part.len() > 16_384 {
                    return Err(worker::Error::RustError("TURN response too large".into()));
                }
                bytes.extend(part);
            }
            serde_json::from_slice::<Value>(&bytes)
                .map_err(|_| worker::Error::RustError("Invalid TURN response".into()))
        };
        let result = select(
            Box::pin(operation),
            Box::pin(Delay::from(Duration::from_secs(8))),
        )
        .await;
        controller.abort();
        let Either::Left((Ok(mut value), _)) = result else {
            return Ok(fallback);
        };
        let Some(servers) = value["iceServers"].as_array_mut() else {
            return Ok(fallback);
        };
        for server in servers.iter_mut() {
            let urls = match &server["urls"] {
                Value::Array(a) => a.clone(),
                Value::String(s) => vec![json!(s)],
                _ => vec![],
            };
            server["urls"] = json!(
                urls.into_iter()
                    .filter(|u| u.as_str().is_some_and(|s| !s
                        .split('?')
                        .next()
                        .unwrap_or(s)
                        .ends_with(":53")))
                    .collect::<Vec<_>>()
            );
        }
        servers.retain(|s| s["urls"].as_array().is_some_and(|u| !u.is_empty()));
        let Some(mut managed) =
            calls::validate_ice_servers(&json!(servers)).and_then(|v| v.as_array().cloned())
        else {
            return Ok(fallback);
        };
        if !managed
            .iter()
            .any(|s| s["credential"].as_str().is_some_and(|s| !s.is_empty()))
        {
            return Ok(fallback);
        }
        let mut combined = fallback["iceServers"]
            .as_array()
            .cloned()
            .unwrap_or_default();
        combined.append(&mut managed);
        let Some(ice) = calls::validate_ice_servers(&json!(combined)) else {
            return Ok(fallback);
        };
        Ok(
            json!({"iceServers":ice,"relayAvailable":true,"turnStatus":"ready","expiresAt":now+3_600_000-30_000}),
        )
    }
}
pub struct AiProvider {
    pub env: Env,
    pub signal: worker::AbortSignal,
}
#[async_trait(?Send)]
impl summary::SummaryProvider for AiProvider {
    async fn summarize(&self, model: &str, input: Value) -> Result<Value> {
        let fail = || {
            Error::new(
                502,
                "The AI provider is temporarily unavailable. Try again later.",
            )
            .with_code("summary-provider")
        };
        if self.signal.aborted() {
            return Err(Error::new(408, "AI summary was cancelled.").with_code("summary-cancelled"));
        }
        let ai = self.env.ai("AI").map_err(|_| fail())?;
        let controller = AbortController::default();
        let signals = js_sys::Array::new();
        signals.push(self.signal.as_ref());
        signals.push(controller.signal().as_ref());
        let constructor =
            js_sys::Reflect::get(&js_sys::global(), &JsValue::from_str("AbortSignal"))
                .map_err(|_| fail())?;
        let any = js_sys::Reflect::get(&constructor, &JsValue::from_str("any"))
            .map_err(|_| fail())?
            .dyn_into::<js_sys::Function>()
            .map_err(|_| fail())?;
        let signal = any.call1(&constructor, &signals).map_err(|_| fail())?;
        let options = js_sys::Object::new();
        js_sys::Reflect::set(&options, &JsValue::from_str("signal"), &signal)
            .map_err(|_| fail())?;
        let run = js_sys::Reflect::get(ai.as_ref(), &JsValue::from_str("run"))
            .map_err(|_| fail())?
            .dyn_into::<js_sys::Function>()
            .map_err(|_| fail())?;
        let input = input
            .serialize(&serde_wasm_bindgen::Serializer::json_compatible())
            .map_err(|_| fail())?;
        let promise = run
            .call3(ai.as_ref(), &JsValue::from_str(model), &input, &options)
            .map_err(|_| fail())?
            .dyn_into::<js_sys::Promise>()
            .map_err(|_| fail())?;
        let operation = wasm_bindgen_futures::JsFuture::from(promise);
        let outcome = select(
            Box::pin(operation),
            Box::pin(Delay::from(Duration::from_secs(25))),
        )
        .await;
        controller.abort();
        if self.signal.aborted() {
            return Err(Error::new(408, "AI summary was cancelled.").with_code("summary-cancelled"));
        }
        match outcome {
            Either::Left((Ok(value), _)) => {
                serde_wasm_bindgen::from_value(value).map_err(|_| fail())
            }
            Either::Left((Err(_), _)) => Err(fail()),
            Either::Right(_) => Err(Error::new(
                504,
                "AI summary took too long. You can try again later.",
            )
            .with_code("summary-timeout")),
        }
    }
}
