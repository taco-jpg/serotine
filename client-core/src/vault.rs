//! V5 vault write protocol. A confirmed IndexedDB transaction precedes every
//! relay anchor. Only encrypted rows, IVs and public metadata enter Rust memory.
use crate::{
    envelope::{Result, Shared, dict, encode, get, wait},
    keys::subtle,
    protocol,
};
use js_sys::{Array, Date, Object, Promise, Reflect, Uint8Array};
use serde_json::json;
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;
use web_sys::CryptoKey;

#[wasm_bindgen]
extern "C" {
    pub type VaultPort;
    #[wasm_bindgen(method, catch)]
    fn relay(this: &VaultPort, action: &str, data: &Object) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn serialize(this: &VaultPort, data: &JsValue) -> Result<Uint8Array>;
    #[wasm_bindgen(method, catch)]
    fn persist(
        this: &VaultPort,
        next: &Object,
        digest: &str,
        id: &JsValue,
        entry: &JsValue,
    ) -> Result<Promise>;
    #[wasm_bindgen(method, catch)]
    fn issue(this: &VaultPort) -> Result<Promise>;
    #[wasm_bindgen(method)]
    fn failure(this: &VaultPort, message: &str) -> JsValue;
}
fn invalid() -> JsValue {
    js_sys::Error::new("Invalid v5 vault record.").into()
}
fn text(row: &JsValue, field: &str) -> Result<String> {
    get(row, field)?.as_string().ok_or_else(invalid)
}
fn number(v: &JsValue) -> Result<f64> {
    v.as_f64()
        .filter(|n| {
            n.is_finite() && n.fract() == 0. && *n >= 0. && *n <= protocol::MAX_SAFE_INTEGER as f64
        })
        .ok_or_else(invalid)
}
fn algorithm(iv: &Uint8Array, tag: &str) -> Result<Object> {
    if iv.length() != 12 {
        return Err(invalid());
    }
    dict(&[
        ("name", "AES-GCM".into()),
        ("iv", iv.clone().into()),
        ("additionalData", Uint8Array::from(tag.as_bytes()).into()),
    ])
}
#[wasm_bindgen(js_name=sealVaultRecord)]
pub async fn seal(key: &CryptoKey, tag: &str, body: Uint8Array) -> Result<Object> {
    let body = Shared(body);
    let mut nonce = [0; 12];
    getrandom::getrandom(&mut nonce).map_err(|_| invalid())?;
    let iv = Uint8Array::from(&nonce[..]);
    let data =
        wait(subtle()?.encrypt_with_object_and_js_u8_array(&algorithm(&iv, tag)?, key, &body.0))
            .await?;
    dict(&[("iv", iv.into()), ("data", data)])
}
#[wasm_bindgen(js_name=openVaultRecord)]
pub async fn open(key: &CryptoKey, tag: &str, row: JsValue) -> Result<Uint8Array> {
    let iv = get(&row, "iv")?
        .dyn_into::<Uint8Array>()
        .map_err(|_| invalid())?;
    let data = Uint8Array::new(&get(&row, "data")?);
    let plain =
        wait(subtle()?.decrypt_with_object_and_js_u8_array(&algorithm(&iv, tag)?, key, &data))
            .await?;
    // The caller owns this buffer and wipes it in a finally block after parsing.
    Ok(Uint8Array::new(&plain))
}
#[wasm_bindgen(js_name=vaultToken)]
pub fn token(row: &JsValue) -> Result<String> {
    let previous = text(row, "previous")?;
    if !protocol::hash(&previous) {
        return Err(invalid());
    }
    let tuple = json!([
        previous,
        encode(&get(row, "iv")?),
        encode(&get(row, "data")?)
    ]);
    Ok(hex::encode(Sha256::digest(
        protocol::js_json(&tuple).as_bytes(),
    )))
}
fn device(port: &VaultPort) -> Result<String> {
    let device = text(&get(port, "snapshot")?, "device")?;
    if !protocol::hash(&device) {
        return Err(invalid());
    }
    Ok(device)
}
async fn anchor(port: &VaultPort, previous: &str, next: &str) -> Result<()> {
    let data = dict(&[
        ("device", device(port)?.into()),
        ("previous", previous.into()),
        ("token", next.into()),
    ])?;
    wait(port.relay("anchor", &data)).await?;
    Ok(())
}
#[wasm_bindgen(js_name=reconcileVault)]
pub async fn reconcile(port: &VaultPort) -> Result<f64> {
    let status = wait(port.relay("status", &dict(&[("device", device(port)?.into())])?)).await?;
    let available = number(&get(&status, "available")?)?;
    let remote = text(&status, "token")?;
    let current = text(port, "current")?;
    if remote != current {
        if remote != text(&get(port, "head")?, "previous")? {
            return Err(
                port.failure("The local v5 state is behind the relay. Link a fresh device.")
            );
        }
        // Replay only the exact durable successor after an interrupted anchor.
        anchor(port, &remote, &current).await?;
    }
    Ok(available)
}
async fn persist(port: &VaultPort, journal: &JsValue) -> Result<()> {
    let owner = text(port, "owner")?;
    let previous = text(port, "current")?;
    if !protocol::public_key(&owner) || !protocol::hash(&previous) {
        return Err(invalid());
    }
    let key: CryptoKey = get(port, "storage")?.unchecked_into();
    let snapshot = get(port, "snapshot")?;
    let next = seal(
        &key,
        &format!("v5/state/{owner}/{previous}"),
        port.serialize(&snapshot)?,
    )
    .await?;
    Reflect::set(&next, &"previous".into(), &previous.as_str().into())?;
    let digest = token(&next)?;
    let (id, entry) = if journal.is_undefined() {
        (JsValue::UNDEFINED, JsValue::UNDEFINED)
    } else {
        let id = text(journal, "id")?;
        let entry = seal(
            &key,
            &format!("v5/journal/{owner}/{id}"),
            port.serialize(&get(journal, "value")?)?,
        )
        .await?;
        (id.into(), entry.into())
    };
    // The host compares the old head and inserts the journal row in the
    // same strict read-write transaction. Never await network I/O inside it.
    wait(port.persist(&next, &digest, &id, &entry)).await?;
    anchor(port, &previous, &digest).await
}
#[wasm_bindgen(js_name=commitVault)]
pub async fn commit(port: &VaultPort, journal: JsValue) -> Result<()> {
    persist(port, &journal).await
}
#[wasm_bindgen(js_name=replenishVault)]
pub async fn replenish(port: &VaultPort, available: f64) -> Result<()> {
    let available = number(&JsValue::from_f64(available))?;
    let snapshot = get(port, "snapshot")?
        .dyn_into::<Object>()
        .map_err(|_| invalid())?;
    let saved = get(&snapshot, "publishing")?;
    let batch = if saved.is_undefined() {
        if available >= 3. {
            return Ok(());
        }
        let keys = Array::new();
        for _ in available as u32..6 {
            keys.push(&wait(port.issue()).await?);
        }
        Reflect::set(&snapshot, &"publishing".into(), &keys)?;
        persist(port, &JsValue::UNDEFINED).await?;
        keys
    } else {
        saved.dyn_into::<Array>().map_err(|_| invalid())?
    };
    let keys = Array::new();
    let now = Date::now();
    for key in batch.iter() {
        if number(&get(&key, "expires")?)? > now {
            keys.push(&key);
        }
    }
    if keys.length() != 0 {
        let data = dict(&[("device", device(port)?.into()), ("keys", keys.into())])?;
        wait(port.relay("publish", &data)).await?;
    }
    Reflect::delete_property(&snapshot, &"publishing".into())?;
    persist(port, &JsValue::UNDEFINED).await
}
