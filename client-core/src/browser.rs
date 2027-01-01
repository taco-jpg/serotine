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

#[wasm_bindgen(js_name = eventText)]
pub fn event_text(json: &str) -> Result<String, JsValue> {
    Ok(crate::events::event_text(&parse(json)?))
}

#[wasm_bindgen(js_name = groupText)]
pub fn group_text(json: &str) -> Result<String, JsValue> {
    Ok(crate::events::group_text(&parse(json)?))
}

#[wasm_bindgen(js_name = privateDestroyCutoffs)]
pub fn destroy_cutoffs(owner: &str, controls: &str) -> Result<String, JsValue> {
    Ok(
        crate::events::destroy_cutoffs(owner, &parse::<Vec<serde_json::Value>>(controls)?)
            .to_string(),
    )
}

#[wasm_bindgen(js_name = retentionScope)]
pub fn retention_scope(json: &str) -> Result<String, JsValue> {
    Ok(crate::protocol::retention_scope_id(&parse(json)?))
}

#[wasm_bindgen(js_name = validGroupInvitation)]
pub fn invitation(json: &str, now: f64) -> bool {
    parse(json).is_ok_and(|i| crate::protocol::valid_group_invitation(&i, now as i64))
}

#[wasm_bindgen(js_name = validGroupAcceptance)]
pub fn acceptance(json: &str, now: f64) -> bool {
    parse(json).is_ok_and(|a| crate::protocol::valid_group_acceptance(&a, now as i64))
}

#[wasm_bindgen(js_name = messagingModel)]
pub fn messaging_model(data: &str, now: f64, include_deleted: bool) -> Result<String, JsValue> {
    Ok(crate::model::reduce(&parse(data)?, now as i64, include_deleted)?.to_string())
}

#[wasm_bindgen(js_name = validRelayResult)]
pub fn valid_relay_result(action: &str, response: &str, request: &str, owner: &str) -> bool {
    let (Ok(v), Ok(data)) = (parse(response), parse(request)) else {
        return false;
    };
    crate::relay::valid_response(action, &v, &data, owner)
}

#[wasm_bindgen(js_name = validRetentionDescriptor)]
pub fn valid_retention_descriptor(json: &str, now: f64) -> bool {
    parse(json).is_ok_and(|value| crate::protocol::valid_retention_descriptor(&value, now as i64))
}

#[wasm_bindgen(js_name = validSignedEvent)]
pub fn valid_signed_event(json: &str, transport: &str, now: f64) -> bool {
    let (Ok(e), Ok(t)) = (parse(json), parse(transport)) else {
        return false;
    };
    crate::validation::signed_event(&e, &t, now as i64)
}
#[wasm_bindgen(js_name = validSignedGroup)]
pub fn valid_signed_group(json: &str, now: f64) -> bool {
    parse(json).is_ok_and(|g| crate::validation::group(&g, now as i64))
}
