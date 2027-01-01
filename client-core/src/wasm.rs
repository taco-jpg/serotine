//! Public-only WASM boundary: keys remain in the browser's existing provider.
use crate::*;
use wasm_bindgen::prelude::*;

fn js_error(message: &str) -> JsValue {
    JsValue::from_str(message)
}
fn parse(text: &str) -> std::result::Result<Value, JsValue> {
    serde_json::from_str(text).map_err(|_| js_error("invalid JSON"))
}
fn timestamp(value: f64) -> std::result::Result<i64, JsValue> {
    if !value.is_finite() || value.fract() != 0.0 || value.abs() > protocol::MAX_SAFE_INTEGER as f64
    {
        return Err(js_error("invalid timestamp"));
    }
    Ok(value as i64)
}

#[wasm_bindgen(js_name = signingText)]
pub fn signing_text_js(
    action: &str,
    payload_json: &str,
    address: &str,
    time: f64,
    nonce: &str,
) -> std::result::Result<String, JsValue> {
    signing_text(
        action,
        &parse(payload_json)?,
        address,
        timestamp(time)?,
        nonce,
    )
    .map_err(js_error)
}

#[wasm_bindgen(js_name = verifyProof)]
pub fn verify_proof_js(
    action: &str,
    payload_json: &str,
    proof_json: &str,
    now: f64,
) -> std::result::Result<(), JsValue> {
    let proof = serde_json::from_str(proof_json).map_err(|_| js_error("invalid proof"))?;
    verify_proof(action, &parse(payload_json)?, &proof, timestamp(now)?).map_err(js_error)
}

#[wasm_bindgen(js_name = authenticatedBundleId)]
pub fn bundle_id_js(bundle_json: &str, address: &str) -> std::result::Result<String, JsValue> {
    authenticated_bundle_id(&parse(bundle_json)?, address).map_err(js_error)
}

#[wasm_bindgen(js_name = confirmReadback)]
pub fn confirm_readback_js(
    address: &str,
    local_id: &str,
    bundle_json: &str,
    saved_pin: Option<String>,
) -> std::result::Result<(), JsValue> {
    confirm_readback(
        address,
        local_id,
        &parse(bundle_json)?,
        saved_pin.as_deref(),
    )
    .map_err(js_error)
}

#[wasm_bindgen(js_name = restoreSeedSource)]
pub fn restore_seed_source_js(
    owner: &str,
    backup_has_seed: bool,
    saved_owner: Option<String>,
    saved_has_seed: bool,
    self_pin: Option<String>,
) -> std::result::Result<String, JsValue> {
    let source = restore_seed_source(
        owner,
        backup_has_seed,
        saved_owner.as_deref(),
        saved_has_seed,
        self_pin.as_deref(),
    )
    .map_err(js_error)?;
    Ok(match source {
        SeedSource::Backup => "backup",
        SeedSource::SameOwnerSaved => "same-owner-saved",
        SeedSource::NeedsFreshSeed => "needs-fresh-seed",
    }
    .into())
}

#[wasm_bindgen(js_name = checkRestoreBundle)]
pub fn check_restore_bundle_js(
    owner: &str,
    bundle_json: &str,
    saved_pin: Option<String>,
) -> std::result::Result<(), JsValue> {
    check_restore_bundle(owner, &parse(bundle_json)?, saved_pin.as_deref())
        .map(|_| ())
        .map_err(js_error)
}

#[wasm_bindgen(js_name = legacyMessageKey)]
pub fn legacy_message_key_js(
    owner: &str,
    peer: &str,
    sender: &str,
    id: &str,
) -> std::result::Result<String, JsValue> {
    let key = LegacyMessageKey::new(owner, peer, sender, id).map_err(js_error)?;
    Ok(json!({"database": key.database_name(), "key": key.parts()}).to_string())
}

#[wasm_bindgen(js_name = wrapInfo)]
pub fn wrap_info_js(
    sender: &str,
    recipient: &str,
    sender_id: &str,
    recipient_id: &str,
    iv: &str,
    role: &str,
    encapsulation: &str,
) -> std::result::Result<String, JsValue> {
    packet::wrap_info(
        sender,
        recipient,
        sender_id,
        recipient_id,
        iv,
        role,
        encapsulation,
    )
    .map_err(js_error)
}

#[wasm_bindgen(js_name = headerAad)]
pub fn header_aad_js(header_json: &str) -> std::result::Result<String, JsValue> {
    packet::header_aad(&parse(header_json)?).map_err(js_error)
}

#[wasm_bindgen(js_name = packetSigningText)]
pub fn packet_signing_text_js(
    header_json: &str,
    ciphertext: &str,
) -> std::result::Result<String, JsValue> {
    packet::packet_signing_text(&parse(header_json)?, ciphertext).map_err(js_error)
}

#[wasm_bindgen(js_name = inspectClassicalPacket)]
pub fn inspect_classical_packet_js(
    packed: &str,
    owner: &str,
    local_id: &str,
    peer: &str,
    direction: Option<String>,
) -> std::result::Result<String, JsValue> {
    packet::inspect_classical_packet(packed, owner, local_id, peer, direction.as_deref())
        .map(|v| v.to_string())
        .map_err(js_error)
}
