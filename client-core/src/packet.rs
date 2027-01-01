//! V4 message and v5 protected header framing and public cryptographic transcript construction.
//! This module never receives private keys, a content key, or plaintext.
//! A successful classical inspection is NOT sufficient to release plaintext:
//! the host must verify ML-DSA, decapsulate the exact hybrid KEM, unwrap and
//! authenticate AES-GCM, then commit the authenticated peer pin.
use crate::{Result, authenticated_bundle_id};
use base64::{Engine, engine::general_purpose::STANDARD};
use serde_json::{Value, json};
use serotine_core::protocol::{self, MAX_PACKET_LENGTH, SUITE};
use sha2::{Digest, Sha512};

const INVALID: &str = "invalid packet";

/// The calling operation chooses the expected transcript domain. Never
/// negotiate it based on an incoming version field.
#[derive(Clone, Copy)]
pub(crate) enum Domain {
    Message,
    #[cfg(feature = "v5-preview")]
    RatchetHeader,
}
impl Domain {
    pub(crate) fn suite(self) -> &'static str {
        match self {
            Self::Message => SUITE,
            #[cfg(feature = "v5-preview")]
            Self::RatchetHeader => "Serotine-v5/protected-ratchet-header/1",
        }
    }
    pub(crate) fn version(self) -> u8 {
        match self {
            Self::Message => 4,
            #[cfg(feature = "v5-preview")]
            Self::RatchetHeader => 5,
        }
    }
}
const HEADER: &[&str] = &[
    "version",
    "suite",
    "sender",
    "recipient",
    "recipientId",
    "iv",
    "to",
    "sent",
];
const PACKET: &[&str] = &[
    "version",
    "suite",
    "sender",
    "recipient",
    "recipientId",
    "iv",
    "to",
    "sent",
    "ciphertext",
    "signature",
    "pqSignature",
];

fn field<'a>(object: &'a Value, key: &str) -> Result<&'a str> {
    object.get(key).and_then(Value::as_str).ok_or(INVALID)
}

fn context(
    domain: Domain,
    sender: &str,
    recipient: &str,
    sender_id: &str,
    recipient_id: &str,
    iv: &str,
) -> Result<Vec<Value>> {
    if !protocol::public_key(sender)
        || !protocol::public_key(recipient)
        || !protocol::lower_hex(sender_id, 128)
        || !protocol::lower_hex(recipient_id, 128)
        || protocol::decode_base64(iv, 12).is_none()
    {
        return Err(INVALID);
    }
    Ok(vec![
        json!(domain.suite()),
        json!(domain.version()),
        json!(sender),
        json!(recipient),
        json!(sender_id),
        json!(recipient_id),
        json!(iv),
    ])
}

fn transcript(mut prefix: Vec<Value>, ctx: &[Value], tail: &[Value]) -> String {
    prefix.extend_from_slice(ctx);
    prefix.extend_from_slice(tail);
    protocol::js_json(&Value::Array(prefix))
}

/// HKDF info is SHA-512 of the original v4 role-bound transcript.
/// The host supplies the original hybrid KEM shared secret and nonce salt.
pub fn wrap_info(
    sender: &str,
    recipient: &str,
    sender_id: &str,
    recipient_id: &str,
    iv: &str,
    role: &str,
    encapsulation: &str,
) -> Result<String> {
    let ctx = context(
        Domain::Message,
        sender,
        recipient,
        sender_id,
        recipient_id,
        iv,
    )?;
    info(ctx, role, encapsulation)
}
#[cfg(target_arch = "wasm32")]
pub(crate) fn header_wrap_info(
    domain: Domain,
    header: &Value,
    sender_id: &str,
    role: &str,
    encapsulation: &str,
) -> Result<String> {
    let ctx = context(
        domain,
        field(&header["sender"], "address")?,
        field(header, "recipient")?,
        sender_id,
        field(header, "recipientId")?,
        field(header, "iv")?,
    )?;
    info(ctx, role, encapsulation)
}
fn info(ctx: Vec<Value>, role: &str, encapsulation: &str) -> Result<String> {
    if !matches!(role, "to" | "sent") || protocol::decode_base64(encapsulation, 1665).is_none() {
        return Err(INVALID);
    }

    let text = transcript(
        vec![json!("key wrap"), json!(role)],
        &ctx,
        &[json!(encapsulation)],
    );
    Ok(STANDARD.encode(Sha512::digest(text.as_bytes())))
}

fn validated_header(domain: Domain, header: &Value) -> Result<(String, Vec<Value>)> {
    if !protocol::exact(header, HEADER, &[])
        || header["version"] != json!(domain.version())
        || header["suite"] != domain.suite()
    {
        return Err(INVALID);
    }
    let sender = field(&header["sender"], "address")?;
    let sender_id = authenticated_bundle_id(&header["sender"], sender)?;
    let ctx = context(
        domain,
        sender,
        field(header, "recipient")?,
        &sender_id,
        field(header, "recipientId")?,
        field(header, "iv")?,
    )?;
    for role in ["to", "sent"] {
        let slot = &header[role];
        if !protocol::exact(slot, &["encapsulation", "wrapped"], &[])
            || protocol::decode_base64(field(slot, "encapsulation")?, 1665).is_none()
            || protocol::decode_base64(field(slot, "wrapped")?, 40).is_none()
        {
            return Err(INVALID);
        }
    }
    Ok((sender_id, ctx))
}

/// Exact UTF-8 JSON AAD, encoded as canonical padded base64 for the host.
pub fn header_aad(header: &Value) -> Result<String> {
    aad_for(Domain::Message, header)
}
pub(crate) fn aad_for(domain: Domain, header: &Value) -> Result<String> {
    let (_, ctx) = validated_header(domain, header)?;
    let text = transcript(
        vec![json!("payload")],
        &ctx,
        &[
            header["sender"]["binding"].clone(),
            header["to"]["encapsulation"].clone(),
            header["to"]["wrapped"].clone(),
            header["sent"]["encapsulation"].clone(),
            header["sent"]["wrapped"].clone(),
        ],
    );
    Ok(STANDARD.encode(text.as_bytes()))
}

fn check_ciphertext(ciphertext: &str) -> Result<()> {
    if ciphertext.len() > MAX_PACKET_LENGTH || ciphertext.len() < 24 {
        return Err(INVALID);
    }
    let raw = STANDARD.decode(ciphertext).map_err(|_| INVALID)?;
    if raw.len() < 16 || STANDARD.encode(&raw) != ciphertext {
        return Err(INVALID);
    }
    Ok(())
}

pub(crate) fn signing_text(domain: Domain, aad: &str, ciphertext: &str) -> Result<String> {
    check_ciphertext(ciphertext)?;
    Ok(protocol::js_json(&json!([
        domain.suite(),
        "signed packet",
        aad,
        ciphertext
    ])))
}

/// Both ECDSA and ML-DSA must sign this exact UTF-8 text.
pub fn packet_signing_text(header: &Value, ciphertext: &str) -> Result<String> {
    signing_text(Domain::Message, &header_aad(header)?, ciphertext)
}

/// Strict canonical v4 parsing, direction/identity binding and ECDSA validation.
/// The returned public metadata is for the trusted host's mandatory ML-DSA,
/// KEM, AES-KW and AES-GCM operations. Never treat this as a verified message.
pub fn inspect_classical_packet(
    packed: &str,
    owner: &str,
    local_id: &str,
    peer: &str,
    direction: Option<&str>,
) -> Result<Value> {
    inspect(Domain::Message, packed, owner, local_id, peer, direction)
}
pub(crate) fn inspect(
    domain: Domain,
    packed: &str,
    owner: &str,
    local_id: &str,
    peer: &str,
    direction: Option<&str>,
) -> Result<Value> {
    if packed.len() > MAX_PACKET_LENGTH
        || !protocol::public_key(owner)
        || !protocol::public_key(peer)
        || !protocol::lower_hex(local_id, 128)
        || !matches!(direction, None | Some("incoming") | Some("outgoing"))
    {
        return Err(INVALID);
    }
    let packet: Value = serde_json::from_str(packed).map_err(|_| INVALID)?;
    if !protocol::exact(&packet, PACKET, &[]) || protocol::js_json(&packet) != packed {
        return Err(INVALID);
    }
    let mut header = packet.clone();
    let fields = header.as_object_mut().ok_or(INVALID)?;
    for key in ["ciphertext", "signature", "pqSignature"] {
        fields.remove(key);
    }
    let (sender_id, _) = validated_header(domain, &header)?;
    let sender = field(&header["sender"], "address")?;
    let recipient = field(&header, "recipient")?;
    let recipient_id = field(&header, "recipientId")?;
    let incoming = direction != Some("outgoing") && recipient == owner && sender == peer;
    let outgoing = direction != Some("incoming") && recipient == peer && sender == owner;
    if (!incoming && !outgoing)
        || (incoming && recipient_id != local_id)
        || (outgoing && sender_id != local_id)
    {
        return Err(INVALID);
    }
    let aad = aad_for(domain, &header)?;
    let signed = signing_text(domain, &aad, field(&packet, "ciphertext")?)?;
    let signature = protocol::decode_base64(field(&packet, "signature")?, 64).ok_or(INVALID)?;
    if !protocol::verify_ecdsa(sender, &signature, &signed)
        || protocol::decode_base64(field(&packet, "pqSignature")?, 4627).is_none()
    {
        return Err(INVALID);
    }
    Ok(json!({
        "aadBase64": aad,
        "signedText": signed,
        "senderId": sender_id,
        "role": if incoming { "to" } else { "sent" },
        "peerId": if incoming { sender_id.as_str() } else { recipient_id }
    }))
}
