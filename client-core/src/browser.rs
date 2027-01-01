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

/// The privileged host independently authenticates the caller, fixes the
/// origin and caps the response. This boundary preserves the signed bytes.
#[wasm_bindgen(js_name=nativeRequest)]
pub fn native_request(
    path: &str,
    method: &str,
    headers: &str,
    body: Option<Vec<u8>>,
) -> Result<Option<String>, JsValue> {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let map: std::collections::BTreeMap<String, String> = parse(headers)?;
    let pairs: Vec<_> = map.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
    let approved = crate::host_policy::approve_request(path, method, &pairs, body.as_deref())
        .map_err(|_| js_sys::Error::new("This native request is not allowed."))?;
    Ok(approved.body().map(|b| STANDARD.encode(b)))
}

#[wasm_bindgen(js_name=nativeResponse)]
pub fn native_response(status: u16, encoded: &str) -> Result<Vec<u8>, JsValue> {
    use crate::host_policy::MAX_RESPONSE_BYTES;
    use base64::{Engine, engine::general_purpose::STANDARD};
    let invalid =
        || js_sys::Error::new("The native connection returned invalid or oversized data.");
    if !(200..600).contains(&status)
        || (300..400).contains(&status)
        || encoded.len() > MAX_RESPONSE_BYTES.div_ceil(3) * 4
    {
        return Err(invalid().into());
    }
    let body = STANDARD.decode(encoded).map_err(|_| invalid())?;
    if body.len() > MAX_RESPONSE_BYTES || (matches!(status, 204 | 205) && !body.is_empty()) {
        return Err(invalid().into());
    }
    Ok(body)
}

#[wasm_bindgen(js_name=validSignal)]
pub fn valid_signal(kind: &str, data: &str, now: f64) -> bool {
    if kind == "frame" {
        return serotine_core::socket::parse(data).is_some();
    }
    if kind == "stun" {
        return serotine_core::calls::valid_stun_url(data);
    }
    if kind == "room-id" {
        return serotine_core::rooms::valid_room_id(data);
    }
    if kind == "sdp" {
        return serotine_core::direct::valid_sdp(data);
    }
    parse(data).is_ok_and(|value| crate::signaling::check(kind, &value, now as i64))
}

#[wasm_bindgen(js_name=directSignalText)]
pub fn direct_signal_text(json: &str) -> Result<String, JsValue> {
    Ok(serotine_core::direct::signal_text(&parse(json)?))
}

#[wasm_bindgen(js_name=legacyFileLimit)]
pub fn legacy_file_limit(members: usize, group: &str) -> f64 {
    crate::media::legacy_limit(members, group) as f64
}
#[wasm_bindgen(js_name=attachmentName)]
pub fn attachment_name(name: &str) -> String {
    crate::media::filename(name)
}
#[wasm_bindgen(js_name=attachmentMime)]
pub fn attachment_mime(input: &str) -> String {
    crate::media::mime(input)
}
#[wasm_bindgen(js_name=attachmentPreview)]
pub fn attachment_preview(mime: &str) -> Option<String> {
    crate::media::preview(mime).map(str::to_owned)
}
#[wasm_bindgen(js_name=validAttachment)]
pub fn valid_attachment(input: &str) -> bool {
    parse(input).is_ok_and(|v| crate::media::valid_descriptor(&v))
}
#[wasm_bindgen(js_name=uploadReceipt)]
pub fn upload_receipt(input: &str, id: &str, status: &str) -> Option<f64> {
    crate::media::receipt(&parse(input).ok()?, id, status).map(|n| n as f64)
}

#[wasm_bindgen(js_name=communityText)]
pub fn community_text(mode: &str, data: &str) -> Result<String, JsValue> {
    let v = parse(data)?;
    match mode {
        "state" => Ok(serotine_core::rooms::state_text(&v)),
        "handoff" => Ok(serotine_core::rooms::handoff_hash(&v)),
        "invite" => Ok(crate::community::invite_text(&v)),
        "token" => crate::community::token(&v)
            .ok_or_else(|| js_sys::Error::new("Invalid community invite").into()),
        _ => Err(js_sys::Error::new("Unknown community operation").into()),
    }
}
#[wasm_bindgen(js_name=communityInvite)]
pub fn community_invite(token: &str, now: f64) -> Option<String> {
    crate::community::parse_token(token, now as i64)
}
#[wasm_bindgen(js_name=validCommunity)]
pub fn valid_community(mode: &str, data: &str, address: &str, now: f64) -> bool {
    let Ok(v) = parse(data) else { return false };
    match mode {
        "state" => serotine_core::rooms::valid_community_state(&v, now as i64),
        "invite" => crate::community::valid(&v, now as i64),
        "transfers" => crate::protocol::valid_community_transfers(address, &v),
        _ => false,
    }
}

#[wasm_bindgen(js_name=assistantPolicy)]
pub fn assistant_policy(operation: &str, data: &str, cid: &str, now: f64) -> Option<String> {
    let v = parse(data).ok()?;
    match operation {
        "version" => crate::assistant::version(&v),
        "eligible" => crate::assistant::eligible(&v, now as i64).then(|| "allow".to_string()),
        "reserve" => crate::assistant::reserve(&v, cid, now as i64).map(|a| a.to_string()),
        _ => None,
    }
}

#[wasm_bindgen(js_name=backupPreferenceError)]
pub fn backup_preference_error(value: &str, owner: &str, now: f64) -> Option<String> {
    match parse(value) {
        Ok(p) => crate::preferences::validate(&p, owner, now as i64)
            .err()
            .map(str::to_owned),
        Err(_) => Some("The saved chat preferences are invalid.".into()),
    }
}

#[wasm_bindgen(js_name=pairingCode)]
pub fn pairing_code(json: &str) -> Result<String, JsValue> {
    crate::pairing::encode(&parse(json)?).map_err(|e| js_sys::Error::new(e).into())
}
#[wasm_bindgen(js_name=readPairingCode)]
pub fn read_pairing_code(code: &str, peer: &str, owner: &str, now: f64) -> Result<String, JsValue> {
    crate::pairing::decode(code, peer, owner, now as i64).map_err(|e| js_sys::Error::new(e).into())
}
#[wasm_bindgen(js_name=discoveryServer)]
pub fn discovery_server(value: &str) -> Result<String, JsValue> {
    crate::pairing::discovery(value).map_err(|e| js_sys::Error::new(e).into())
}
#[wasm_bindgen(js_name=directFrames)]
pub fn direct_frames(id: &str, encrypted: &str, limit: usize) -> Result<Vec<String>, JsValue> {
    crate::pairing::split(id, encrypted, limit).map_err(|e| js_sys::Error::new(e).into())
}
#[wasm_bindgen]
#[derive(Default)]
pub struct DirectAssembly(crate::pairing::Assembly);
#[wasm_bindgen]
impl DirectAssembly {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }
    pub fn append(&mut self, wire: &str) -> Result<Option<String>, JsValue> {
        self.0
            .append(wire)
            .map_err(|e| js_sys::Error::new(e).into())
    }
}

#[wasm_bindgen(js_name=heldForKeys)]
pub fn held_for_keys(record: &str, owner: &str) -> bool {
    parse(record).is_ok_and(|v| crate::model::held_for_keys(&v, owner))
}
