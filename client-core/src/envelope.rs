//! V4 transport and v5 protected headers. The PQ algorithms are the version-pinned providers
//! passed by the host. WebCrypto keys and secret arrays stay opaque to Rust.
//! No serialized private key, raw shared secret or plaintext in linear memory.
use crate::packet::Domain;
use crate::{authenticated_bundle_id, packet, protocol};
use base64::{Engine, engine::general_purpose::STANDARD};
use js_sys::{Array, Object, Promise, Reflect, Uint8Array};
use serde_json::{Value, json};
use wasm_bindgen::prelude::*;
use wasm_bindgen_futures::JsFuture;
use web_sys::{Crypto, CryptoKey, SubtleCrypto};

pub(super) type Result<T> = std::result::Result<T, JsValue>;

#[wasm_bindgen]
extern "C" {
    pub type Kem;
    #[wasm_bindgen(method, catch)]
    fn encapsulate(this: &Kem, public: &Uint8Array) -> Result<JsValue>;
    #[wasm_bindgen(method, catch)]
    fn decapsulate(this: &Kem, ciphertext: &Uint8Array, key: &JsValue) -> Result<Uint8Array>;
    pub type Dsa;
    #[wasm_bindgen(method, catch)]
    fn sign(this: &Dsa, message: &Uint8Array, key: &JsValue) -> Result<Uint8Array>;
    #[wasm_bindgen(method, catch)]
    fn verify(
        this: &Dsa,
        signature: &Uint8Array,
        message: &Uint8Array,
        key: &Uint8Array,
    ) -> Result<bool>;
    pub type Host;
    #[wasm_bindgen(method, catch, js_name = pinKey)]
    fn pin(this: &Host, owner: &str, peer: &str, id: &str) -> Result<Promise>;
}

pub(super) fn invalid() -> JsValue {
    js_sys::Error::new("Invalid or unauthenticated post-quantum packet.").into()
}
pub(super) fn get(obj: &JsValue, key: &str) -> Result<JsValue> {
    Reflect::get(obj, &key.into())
}
fn value(obj: &JsValue) -> Result<Value> {
    serde_json::from_str(
        &js_sys::JSON::stringify(obj)?
            .as_string()
            .ok_or_else(invalid)?,
    )
    .map_err(|_| invalid())
}
pub(super) fn dict(entries: &[(&str, JsValue)]) -> Result<Object> {
    let obj = Object::new();
    for (name, v) in entries {
        Reflect::set(&obj, &JsValue::from_str(name), v)?;
    }
    Ok(obj)
}
pub(super) fn array(value: &str) -> Array {
    Array::of1(&value.into())
}
fn bytes(encoded: &str) -> Result<Uint8Array> {
    let decoded = STANDARD.decode(encoded).map_err(|_| invalid())?;
    Ok(Uint8Array::from(decoded.as_slice()))
}
fn field<'a>(v: &'a Value, name: &str) -> Result<&'a str> {
    v[name].as_str().ok_or_else(invalid)
}
pub(super) fn encode(v: &JsValue) -> String {
    STANDARD.encode(Uint8Array::new(v).to_vec())
}
pub(super) async fn wait(promise: Result<Promise>) -> Result<JsValue> {
    JsFuture::from(promise?).await
}

pub(super) struct Shared(pub(super) Uint8Array);
impl Drop for Shared {
    fn drop(&mut self) {
        self.0.fill(0, 0, self.0.length());
    }
}

struct Session {
    domain: Domain,
    subtle: SubtleCrypto,
    kem: Kem,
    dsa: Dsa,
    bundle: Value,
    id: String,
    device: JsValue,
}

impl Session {
    fn new(host: &Host, device: JsValue) -> Result<Self> {
        let bundle = value(&get(&device, "bundle")?)?;
        let id =
            authenticated_bundle_id(&bundle, field(&bundle, "address")?).map_err(|_| invalid())?;
        if get(&device, "id")?.as_string().as_ref() != Some(&id) {
            return Err(invalid());
        }
        Ok(Self {
            domain: Domain::Message,
            subtle: get(&js_sys::global(), "crypto")?
                .unchecked_into::<Crypto>()
                .subtle(),
            kem: get(host, "kem")?.unchecked_into(),
            dsa: get(host, "dsa")?.unchecked_into(),
            bundle,
            id,
            device,
        })
    }

    async fn wrapping_key(
        &self,
        header: &Value,
        sender_id: &str,
        role: &str,
        encapsulation: &str,
        secret: Shared,
    ) -> Result<CryptoKey> {
        let iv = field(header, "iv")?;
        let info = packet::header_wrap_info(self.domain, header, sender_id, role, encapsulation)
            .map_err(|_| invalid())?;
        let material = wait(self.subtle.import_key_with_str(
            "raw",
            &secret.0,
            "HKDF",
            false,
            &array("deriveKey"),
        ))
        .await?;
        drop(secret);
        let kdf = dict(&[
            ("name", "HKDF".into()),
            ("hash", "SHA-512".into()),
            ("salt", bytes(iv)?.into()),
            ("info", bytes(&info)?.into()),
        ])?;
        let aes = dict(&[("name", "AES-KW".into()), ("length", 256.into())])?;
        Ok(wait(self.subtle.derive_key_with_object_and_object(
            &kdf,
            material.unchecked_ref(),
            &aes,
            false,
            &Array::of2(&"wrapKey".into(), &"unwrapKey".into()),
        ))
        .await?
        .unchecked_into())
    }

    async fn wrap(
        &self,
        key: &CryptoKey,
        header: &Value,
        role: &str,
        recipient: &Value,
    ) -> Result<Value> {
        let pair = self.kem.encapsulate(&bytes(field(recipient, "kem")?)?)?;
        let secret = Shared(
            get(&pair, "sharedSecret")?
                .dyn_into()
                .map_err(|_| invalid())?,
        );
        let encapsulation = encode(&get(&pair, "cipherText")?);
        let wrapping = self
            .wrapping_key(header, &self.id, role, &encapsulation, secret)
            .await?;
        let wrapped = wait(
            self.subtle
                .wrap_key_with_str("raw", key, &wrapping, "AES-KW"),
        )
        .await?;
        Ok(json!({"encapsulation": encapsulation, "wrapped": encode(&wrapped)}))
    }
}

fn cipher(header: &Value, aad: &str) -> Result<Object> {
    dict(&[
        ("name", "AES-GCM".into()),
        ("iv", bytes(field(header, "iv")?)?.into()),
        ("additionalData", bytes(aad)?.into()),
        ("tagLength", 128.into()),
    ])
}

#[wasm_bindgen(js_name=sealV4)]
pub async fn seal(
    host: Host,
    device: JsValue,
    peer: String,
    recipient: JsValue,
    message: Uint8Array,
) -> Result<String> {
    encrypt(Domain::Message, host, device, peer, recipient, message).await
}
#[cfg(feature = "v5-preview")]
#[wasm_bindgen(js_name=sealV5Header)]
pub async fn seal_header(
    host: Host,
    device: JsValue,
    peer: String,
    recipient: JsValue,
    message: Uint8Array,
) -> Result<String> {
    encrypt(
        Domain::RatchetHeader,
        host,
        device,
        peer,
        recipient,
        message,
    )
    .await
}
async fn encrypt(
    domain: Domain,
    host: Host,
    device: JsValue,
    peer: String,
    recipient: JsValue,
    message: Uint8Array,
) -> Result<String> {
    let mut session = Session::new(&host, device)?;
    session.domain = domain;
    let recipient = value(&recipient)?;
    let recipient_id = authenticated_bundle_id(&recipient, &peer).map_err(|_| invalid())?;
    let mut iv = [0; 12];
    getrandom::getrandom(&mut iv).map_err(|_| invalid())?;
    let aes = dict(&[("name", "AES-GCM".into()), ("length", 256.into())])?;
    let key: CryptoKey = wait(session.subtle.generate_key_with_object(
        &aes,
        true,
        &array("encrypt"),
    ))
    .await?
    .unchecked_into();
    let mut header = json!({"version":domain.version(),"suite":domain.suite(),"sender":session.bundle,
        "recipient":peer,"recipientId":recipient_id,"iv":STANDARD.encode(iv)});
    header["to"] = session.wrap(&key, &header, "to", &recipient).await?;
    header["sent"] = session.wrap(&key, &header, "sent", &session.bundle).await?;
    let aad = packet::aad_for(domain, &header).map_err(|_| invalid())?;
    let encrypted = wait(session.subtle.encrypt_with_object_and_js_u8_array(
        &cipher(&header, &aad)?,
        &key,
        &message,
    ))
    .await?;
    let ciphertext = encode(&encrypted);
    let signed = packet::signing_text(domain, &aad, &ciphertext).map_err(|_| invalid())?;
    let data = Uint8Array::from(signed.as_bytes());
    let sign = dict(&[("name", "ECDSA".into()), ("hash", "SHA-256".into())])?;
    let signature = wait(session.subtle.sign_with_object_and_js_u8_array(
        &sign,
        get(&session.device, "signing")?.unchecked_ref(),
        &data,
    ))
    .await?;
    let pq_signature = session
        .dsa
        .sign(&data, &get(&session.device, "dsaSecret")?)?;
    header["ciphertext"] = ciphertext.into();
    header["signature"] = encode(&signature).into();
    header["pqSignature"] = encode(&pq_signature).into();
    let packed = protocol::js_json(&header);
    if packed.len() > protocol::MAX_PACKET_LENGTH {
        return Err(js_sys::Error::new("This encrypted packet is too large.").into());
    }
    Ok(packed)
}

#[wasm_bindgen(js_name=openV4)]
pub async fn open(
    host: Host,
    device: JsValue,
    peer: String,
    packed: String,
    direction: Option<String>,
) -> Result<js_sys::JsString> {
    decrypt(Domain::Message, host, device, peer, packed, direction).await
}
#[cfg(feature = "v5-preview")]
#[wasm_bindgen(js_name=openV5Header)]
pub async fn open_header(
    host: Host,
    device: JsValue,
    peer: String,
    packed: String,
    direction: String,
) -> Result<js_sys::JsString> {
    decrypt(
        Domain::RatchetHeader,
        host,
        device,
        peer,
        packed,
        Some(direction),
    )
    .await
}
async fn decrypt(
    domain: Domain,
    host: Host,
    device: JsValue,
    peer: String,
    packed: String,
    direction: Option<String>,
) -> Result<js_sys::JsString> {
    let mut session = Session::new(&host, device)?;
    session.domain = domain;
    let owner = field(&session.bundle, "address")?;
    let checked = packet::inspect(
        domain,
        &packed,
        owner,
        &session.id,
        &peer,
        direction.as_deref(),
    )
    .map_err(|_| invalid())?;
    let packet: Value = serde_json::from_str(&packed).map_err(|_| invalid())?;
    let data = Uint8Array::from(field(&checked, "signedText")?.as_bytes());
    if !session.dsa.verify(
        &bytes(field(&packet, "pqSignature")?)?,
        &data,
        &bytes(field(&packet["sender"], "verification")?)?,
    )? {
        return Err(invalid());
    }
    let role = field(&checked, "role")?;
    let slot = &packet[role];
    let encapsulation = field(slot, "encapsulation")?;
    let secret = Shared(
        session
            .kem
            .decapsulate(&bytes(encapsulation)?, &get(&session.device, "kemSecret")?)?,
    );
    let wrapping = session
        .wrapping_key(
            &packet,
            field(&checked, "senderId")?,
            role,
            encapsulation,
            secret,
        )
        .await?;
    let key = wait(session.subtle.unwrap_key_with_js_u8_array_and_str_and_str(
        "raw",
        &bytes(field(slot, "wrapped")?)?,
        &wrapping,
        "AES-KW",
        "AES-GCM",
        false,
        &array("decrypt"),
    ))
    .await?;
    let plain = wait(session.subtle.decrypt_with_object_and_js_u8_array(
        &cipher(&packet, field(&checked, "aadBase64")?)?,
        key.unchecked_ref(),
        &bytes(field(&packet, "ciphertext")?)?,
    ))
    .await?;
    let text = host.decode(&Uint8Array::new(&plain))?;
    if owner != peer {
        wait(host.pin(owner, &peer, field(&checked, "peerId")?)).await?;
    }
    Ok(text)
}

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(method, catch)]
    fn decode(this: &Host, bytes: &Uint8Array) -> Result<js_sys::JsString>;
}
