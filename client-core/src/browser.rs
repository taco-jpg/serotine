//! Browser-facing adapters. JSON is used for small structured values only.
use crate::mentions;
use wasm_bindgen::prelude::*;

fn parse<T: serde::de::DeserializeOwned>(text: &str) -> Result<T, JsValue> {
    serde_json::from_str(text).map_err(|_| JsValue::from_str("invalid client input"))
}

#[wasm_bindgen(js_name = mentionQuery)]
pub fn mention_query(text: &str, start: usize, end: usize) -> String {
    mentions::query(text, start, end).to_string()
}

#[wasm_bindgen(js_name = updateMentions)]
pub fn update_mentions(
    before: &str,
    after: &str,
    spans: &str,
    edit: Option<String>,
) -> Result<String, JsValue> {
    let range = edit.as_deref().map(parse).transpose()?;
    serde_json::to_string(&mentions::update(before, after, parse(spans)?, range))
        .map_err(|_| JsValue::from_str("invalid mention"))
}

#[wasm_bindgen(js_name = insertMention)]
pub fn insert_mention(text: &str, range: &str, key: &str, label: &str) -> Result<String, JsValue> {
    Ok(mentions::insert(text, parse(range)?, key, label)?.to_string())
}

#[wasm_bindgen(js_name = serializeMentions)]
pub fn serialize_mentions(text: &str, spans: &str) -> Result<String, JsValue> {
    Ok(mentions::serialize(text, parse(spans)?)?.to_string())
}

#[wasm_bindgen(js_name = parseFormatting)]
pub fn parse_formatting(text: &str) -> String {
    serde_json::Value::Array(crate::formatting::parse(text)).to_string()
}

#[wasm_bindgen(js_name = mergeDeletions)]
pub fn merge_deletions(remote: &str, local: &str, messages: bool) -> Result<String, JsValue> {
    Ok(crate::history::merge(&parse(remote)?, &parse(local)?, messages)?.to_string())
}
