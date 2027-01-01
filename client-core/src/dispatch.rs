//! V5 packet transactions. The host holds the browser lock, WebCrypto
//! handles, IndexedDB journal and the authenticated directory connection.
//! Only a verified transaction is committed to the vault.
use crate::{
    envelope::{Result, Shared, array, dict, encode, get, wait},
    protocol,
    roster::{Directory, Packet, destinations},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use js_sys::{JsString, Promise, Uint8Array};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;
use web_sys::{CryptoKey, SubtleCrypto};
use zeroize::Zeroizing;

#[wasm_bindgen]
extern "C" {
    pub type Port;
    #[wasm_bindgen(method, catch)]
    fn roster(this: &Port, address: &str) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn wrap(
        this: &Port,
        target: &str,
        address: &str,
        identity: &str,
        data: &str,
    ) -> Result<Promise>;
    #[wasm_bindgen(method, catch, js_name=unwrapFrame)]
    fn unwrap_frame(this: &Port, source: &str, initial: bool, data: &str) -> Result<String>;
    #[wasm_bindgen(method, catch)]
    fn protect(this: &Port, header: &str) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn unprotect(this: &Port, header: &str, direction: &str) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn cached(this: &Port, id: &str) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn commit(this: &Port, id: &str, value: JsValue) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn decode(this: &Port, bytes: &Uint8Array) -> Result<JsString>;
    #[wasm_bindgen(method)]
    fn failure(this: &Port, description: &str) -> JsValue;
}
fn invalid() -> JsValue {
    js_sys::Error::new("Invalid v5 encrypted message.").into()
}
fn ensure(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(invalid()) }
}
fn string(value: &JsValue) -> Result<String> {
    value.as_string().ok_or_else(invalid)
}
fn parse<T: serde::de::DeserializeOwned>(v: JsValue) -> Result<T> {
    serde_json::from_str(&string(&v)?).map_err(|_| invalid())
}
fn digest(data: &str) -> String {
    hex::encode(Sha256::digest(data.as_bytes()))
}
async fn directory(host: &Port, address: &str) -> Result<Directory> {
    parse(wait(host.roster(address)).await?)
}
fn indices(host: &Port) -> Result<(String, String)> {
    let owner = string(&get(host, "owner")?)?;
    let source = string(&get(host, "source")?)?;
    ensure(protocol::public_key(&owner) && protocol::hash(&source))?;
    Ok((owner, source))
}
async fn crypt(
    subtle: &SubtleCrypto,
    key: &[u8],
    iv: &str,
    aad: &str,
    input: &Uint8Array,
    encrypt: bool,
) -> Result<JsValue> {
    let raw = Shared(Uint8Array::from(key));
    let usage = if encrypt { "encrypt" } else { "decrypt" };
    let key: CryptoKey =
        wait(subtle.import_key_with_str("raw", &raw.0, "AES-GCM", false, &array(usage)))
            .await?
            .unchecked_into();
    drop(raw);
    let iv = protocol::decode_base64(iv, 12).ok_or_else(invalid)?;
    let alg = dict(&[
        ("name", "AES-GCM".into()),
        ("iv", Uint8Array::from(iv.as_slice()).into()),
        ("additionalData", Uint8Array::from(aad.as_bytes()).into()),
    ])?;
    if encrypt {
        wait(subtle.encrypt_with_object_and_js_u8_array(&alg, &key, input)).await
    } else {
        wait(subtle.decrypt_with_object_and_js_u8_array(&alg, &key, input)).await
    }
}

#[wasm_bindgen(js_name=sealV5)]
pub async fn seal(
    host: Port,
    peer: String,
    message: Uint8Array,
    id: String,
    event: bool,
) -> Result<String> {
    ensure(protocol::id(&id) && protocol::public_key(&peer))?;
    let (owner, source) = indices(&host)?;
    let subtle = crate::keys::subtle()?;
    let tag = format!("out/{peer}/{id}");
    let hash = hex::encode(
        Uint8Array::new(&wait(subtle.digest_with_str_and_js_u8_array("SHA-256", &message)).await?)
            .to_vec(),
    );
    if event {
        let saved = wait(host.cached(&tag)).await?;
        if !saved.is_null() && !saved.is_undefined() {
            if string(&get(&saved, "digest")?)? != hash {
                return Err(host.failure("This event ID already belongs to different content."));
            }
            return string(&get(&saved, "packed")?);
        }
    }
    let local = directory(&host, &owner).await?;
    let other;
    let remote = if peer == owner {
        &local
    } else {
        other = directory(&host, &peer).await?;
        &other
    };
    let targets =
        destinations(&owner, &peer, &source, &local, remote).map_err(|e| host.failure(e))?;
    let mut iv = [0; 12];
    getrandom::getrandom(&mut iv).map_err(|_| invalid())?;
    let mut packet = Packet::new(
        (&owner, &peer),
        &source,
        &id,
        (&local.head, &remote.head),
        &targets,
        STANDARD.encode(iv),
    );
    let aad = packet.aad();
    let mut secret = Zeroizing::new([0u8; 64]);
    getrandom::getrandom(&mut secret[..32]).map_err(|_| invalid())?;
    secret[32..].copy_from_slice(&Sha256::digest(aad.as_bytes()));
    packet.body = encode(&crypt(&subtle, &secret[..32], &packet.iv, &aad, &message, true).await?);
    let payload = Zeroizing::new(STANDARD.encode(&secret[..]));
    drop(secret);
    let mut frames = Vec::with_capacity(targets.len());
    for (target, (address, identity)) in targets {
        frames.push(parse::<Value>(
            wait(host.wrap(target, address, identity, &payload)).await?,
        )?);
    }
    drop(payload);
    let header = json!({"binding":digest(&aad),"body":digest(&packet.body),"frames":frames});
    packet.header = string(&wait(host.protect(&protocol::js_json(&header))).await?)?;
    let packed = packet.pack(event).map_err(|e| host.failure(e))?;
    let journal = if event {
        dict(&[("digest", hash.into()), ("packed", packed.as_str().into())])?.into()
    } else {
        JsValue::UNDEFINED
    };
    wait(host.commit(&tag, journal)).await?;
    Ok(packed)
}

#[wasm_bindgen(js_name=openV5)]
pub async fn open(
    host: Port,
    peer: String,
    packed: String,
    direction: String,
    event: Option<String>,
) -> Result<JsString> {
    let p = Packet::parse(&packed, event.as_deref()).map_err(|_| invalid())?;
    let (owner, device) = indices(&host)?;
    let index = p
        .slot(&owner, &peer, &device, &direction)
        .map_err(|_| invalid())?;
    let tag = format!("in/{}/{}/{}", p.sender, p.recipient, p.id);
    let hash = digest(&packed);
    if event.is_some() {
        let saved = wait(host.cached(&tag)).await?;
        if !saved.is_null() && !saved.is_undefined() {
            ensure(string(&get(&saved, "digest")?)? == hash)?;
            return get(&saved, "message")?
                .dyn_into::<JsString>()
                .map_err(|_| invalid());
        }
    }
    let header: Value = parse(wait(host.unprotect(&p.header, &direction)).await?)?;
    let aad = p.aad();
    ensure(header["binding"] == digest(&aad) && header["body"] == digest(&p.body))?;
    let frames = header["frames"].as_array().ok_or_else(invalid)?;
    ensure(
        frames.len() == p.targets.len()
            && directory(&host, &p.sender)
                .await?
                .devices
                .contains_key(&p.source),
    )?;
    let frame = &frames[index];
    ensure(protocol::exact(frame, &["initial", "data"], &[]))?;
    let encoded = Zeroizing::new(host.unwrap_frame(
        &p.source,
        frame["initial"].as_bool().ok_or_else(invalid)?,
        frame["data"].as_str().ok_or_else(invalid)?,
    )?);
    let secret = Zeroizing::new(protocol::decode_base64(&encoded, 64).ok_or_else(invalid)?);
    drop(encoded);
    ensure(secret[32..] == Sha256::digest(aad.as_bytes())[..])?;
    let body = STANDARD.decode(&p.body).map_err(|_| invalid())?;
    let plain = Shared(Uint8Array::new(
        &crypt(
            &crate::keys::subtle()?,
            &secret[..32],
            &p.iv,
            &aad,
            &Uint8Array::from(body.as_slice()),
            false,
        )
        .await?,
    ));
    drop(secret);
    let message = host.decode(&plain.0)?;
    drop(plain);
    let journal = if event.is_some() {
        dict(&[("digest", hash.into()), ("message", message.clone().into())])?.into()
    } else {
        JsValue::UNDEFINED
    };
    wait(host.commit(&tag, journal)).await?;
    Ok(message)
}
