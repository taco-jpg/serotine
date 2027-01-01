//! Device setup, proof signing and the two deployed backup profiles.
//! WebCrypto operates on JS handles. No private JWK, seed, password or
//! decrypted backup is converted to a Rust string or Vec.
use crate::envelope::{Dsa, Kem, Result, Shared, array, dict, encode, get, invalid, wait};
use crate::{authenticated_bundle_id, protocol};
use js_sys::{Object, Reflect, Uint8Array};
use serde_json::json;
use wasm_bindgen::prelude::*;
use web_sys::{Crypto, CryptoKey, SubtleCrypto};

#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(method, catch, js_name=keygen)]
    fn encryption_pair(this: &Kem, seed: &Uint8Array) -> Result<JsValue>;
    #[wasm_bindgen(method, catch, js_name=keygen)]
    fn signing_pair(this: &Dsa, seed: &Uint8Array) -> Result<JsValue>;
}
pub(super) fn subtle() -> Result<SubtleCrypto> {
    Ok(get(&js_sys::global(), "crypto")?
        .unchecked_into::<Crypto>()
        .subtle())
}
fn ec() -> Result<Object> {
    dict(&[("name", "ECDSA".into()), ("namedCurve", "P-256".into())])
}
async fn signer(crypto: &SubtleCrypto, source: &Object) -> Result<CryptoKey> {
    let jwk = Object::assign(&Object::new(), source);
    Reflect::set(&jwk, &"key_ops".into(), &array("sign"))?;
    Ok(
        wait(crypto.import_key_with_object("jwk", &jwk, &ec()?, false, &array("sign")))
            .await?
            .unchecked_into(),
    )
}
async fn signature(crypto: &SubtleCrypto, key: &CryptoKey, text: &str) -> Result<JsValue> {
    let algorithm = dict(&[("name", "ECDSA".into()), ("hash", "SHA-256".into())])?;
    wait(crypto.sign_with_object_and_js_u8_array(
        &algorithm,
        key,
        &Uint8Array::from(text.as_bytes()),
    ))
    .await
}
#[wasm_bindgen(js_name=signText)]
pub async fn sign_text(source: Object, text: String) -> Result<String> {
    let crypto = subtle()?;
    let key = signer(&crypto, &source).await?;
    Ok(hex::encode(
        Uint8Array::new(&signature(&crypto, &key, &text).await?).to_vec(),
    ))
}

#[wasm_bindgen(js_name=expandV4)]
pub async fn expand(key: CryptoKey, seed: Uint8Array, kem: Kem, dsa: Dsa) -> Result<Object> {
    let seed = Shared(seed);
    if seed.0.length() != 64 {
        return Err(invalid());
    }
    let crypto = subtle()?;
    let jwk = wait(crypto.export_key("jwk", &key)).await?;
    let signing = signer(&crypto, jwk.unchecked_ref()).await?;
    let public = dict(&[
        ("kty", get(&jwk, "kty")?),
        ("crv", get(&jwk, "crv")?),
        ("x", get(&jwk, "x")?),
        ("y", get(&jwk, "y")?),
    ])?;
    let verify =
        wait(crypto.import_key_with_object("jwk", &public, &ec()?, true, &array("verify"))).await?;
    let raw = wait(crypto.export_key("raw", verify.unchecked_ref())).await?;
    let address = hex::encode(Uint8Array::new(&raw).to_vec());
    let kem_seed = Shared(seed.0.slice(0, 32));
    let encryption = kem.encryption_pair(&kem_seed.0)?;
    drop(kem_seed);
    let authentication = dsa.signing_pair(&seed.0.subarray(32, 64))?;
    drop(seed);
    let kem = encode(&get(&encryption, "publicKey")?);
    let verification = encode(&get(&authentication, "publicKey")?);
    let transcript = protocol::js_json(&json!([
        protocol::SUITE,
        "address binding",
        address,
        kem,
        verification
    ]));
    let binding = encode(&signature(&crypto, &signing, &transcript).await?);
    let bundle = json!({"address":address,"kem":kem,"verification":verification,"binding":binding});
    let id = authenticated_bundle_id(&bundle, &address).map_err(|_| invalid())?;
    let public_bundle = js_sys::JSON::parse(&bundle.to_string())?;
    Object::freeze(public_bundle.unchecked_ref::<Object>());
    dict(&[
        ("bundle", public_bundle),
        ("id", id.into()),
        ("signing", signing.into()),
        ("kemSecret", get(&encryption, "secretKey")?),
        ("dsaSecret", get(&authentication, "secretKey")?),
    ])
}

const FULL_BACKUP_AAD: &[u8] = b"serotine-full-backup:v1:PBKDF2-SHA256-600000:AES-256-GCM";

/// Browser storage enforces the existing host-specific size limits before
/// allocating buffers. AES-GCM authentication finishes before JSON import.
#[wasm_bindgen(js_name=backupCipher)]
pub async fn backup_cipher(
    password: Uint8Array,
    salt: Uint8Array,
    iv: Uint8Array,
    body: Uint8Array,
    full: bool,
    encrypt: bool,
) -> Result<JsValue> {
    let password = Shared(password);
    if salt.length() != 16 || iv.length() != 12 {
        return Err(invalid());
    }
    let crypto = subtle()?;
    let material =
        wait(crypto.import_key_with_str("raw", &password.0, "PBKDF2", false, &array("deriveKey")))
            .await?;
    drop(password);
    let kdf = dict(&[
        ("name", "PBKDF2".into()),
        ("hash", "SHA-256".into()),
        ("iterations", 600_000.into()),
        ("salt", salt.into()),
    ])?;
    let aes = dict(&[("name", "AES-GCM".into()), ("length", 256.into())])?;
    let usage = if encrypt { "encrypt" } else { "decrypt" };
    let key = wait(crypto.derive_key_with_object_and_object(
        &kdf,
        material.unchecked_ref(),
        &aes,
        false,
        &array(usage),
    ))
    .await?;
    let algorithm = dict(&[("name", "AES-GCM".into()), ("iv", iv.into())])?;
    if full {
        Reflect::set(
            &algorithm,
            &"additionalData".into(),
            &Uint8Array::from(FULL_BACKUP_AAD),
        )?;
    }
    if encrypt {
        wait(crypto.encrypt_with_object_and_js_u8_array(&algorithm, key.unchecked_ref(), &body))
            .await
    } else {
        wait(crypto.decrypt_with_object_and_js_u8_array(&algorithm, key.unchecked_ref(), &body))
            .await
    }
}

/// The nonce and authenticated tuple are derived only after validating the
/// exact final-part length. Neither bytes nor the CryptoKey are copied into
/// Wasm memory, including for a 1 GiB transfer.
#[wasm_bindgen(js_name=fileCipher)]
pub async fn file_cipher(
    key: CryptoKey,
    body: Uint8Array,
    descriptor: String,
    encrypt: bool,
) -> Result<JsValue> {
    use crate::protocol::{integer, s};
    let v: serde_json::Value = serde_json::from_str(&descriptor).map_err(|_| invalid())?;
    let number = |k: &str| integer(&v[k]).ok_or_else(invalid);
    let part = crate::media::chunk(
        s(&v, "id"),
        number("size")?,
        number("chunks")?,
        number("index")?,
        s(&v, "ivPrefix"),
    )
    .ok_or_else(invalid)?;
    let tag = serotine_core::files::FILE_UPLOAD_TAG_BYTES as usize;
    if body.length() as usize
        != if encrypt {
            part.bytes - tag
        } else {
            part.bytes
        }
    {
        return Err(invalid());
    }
    let algorithm = dict(&[
        ("name", "AES-GCM".into()),
        ("iv", Uint8Array::from(part.iv.as_slice()).into()),
        (
            "additionalData",
            Uint8Array::from(part.aad.as_bytes()).into(),
        ),
    ])?;
    let crypto = subtle()?;
    if encrypt {
        wait(crypto.encrypt_with_object_and_js_u8_array(&algorithm, &key, &body)).await
    } else {
        wait(crypto.decrypt_with_object_and_js_u8_array(&algorithm, &key, &body)).await
    }
}
