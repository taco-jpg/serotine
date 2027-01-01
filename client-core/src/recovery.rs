//! The full-backup v2 envelope fixes all work factors and lengths here.
//! A file cannot supply an arbitrary allocation or password-hashing cost.
use aes_gcm_siv::{
    Aes256GcmSiv, KeyInit, Nonce,
    aead::{Aead, Payload},
};
use argon2::{Algorithm, Argon2, Params, Version};
use zeroize::Zeroizing;

const AAD: &[u8] = b"serotine-full-backup:v2:Argon2id-v19-65536-3-4:AES-256-GCM-SIV";
const MAX_PLAIN: usize = (100 * 1024 * 1024 - 1024) * 3 / 4;
const INVALID: &str = "Invalid v5 backup or password";

pub fn transform(
    open: bool,
    password: &[u8],
    salt: &[u8],
    nonce: &[u8],
    content: &[u8],
) -> Result<Vec<u8>, &'static str> {
    if !(12..=4096).contains(&password.len())
        || salt.len() != 16
        || nonce.len() != 12
        || if open {
            !(17..=MAX_PLAIN + 16).contains(&content.len())
        } else {
            !(1..=MAX_PLAIN).contains(&content.len())
        }
    {
        return Err(INVALID);
    }
    let params = Params::new(65536, 3, 4, Some(32)).map_err(|_| INVALID)?;
    let kdf = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    kdf.hash_password_into(password, salt, &mut *key)
        .map_err(|_| INVALID)?;
    let cipher = Aes256GcmSiv::new_from_slice(&*key).map_err(|_| INVALID)?;
    let payload = Payload {
        msg: content,
        aad: AAD,
    };
    let nonce = Nonce::from(<[u8; 12]>::try_from(nonce).map_err(|_| INVALID)?);
    if open {
        cipher.decrypt(&nonce, payload)
    } else {
        cipher.encrypt(&nonce, payload)
    }
    .map_err(|_| INVALID)
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=v5Backup)]
pub fn browser(
    open: bool,
    password: Vec<u8>,
    salt: &[u8],
    nonce: &[u8],
    content: Vec<u8>,
) -> Result<Vec<u8>, wasm_bindgen::JsValue> {
    transform(
        open,
        &Zeroizing::new(password),
        salt,
        nonce,
        &Zeroizing::new(content),
    )
    .map_err(wasm_bindgen::JsValue::from_str)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recovery_limits_before_kdf() {
        assert!(transform(true, b"short", &[0; 16], &[0; 12], &[0; 17]).is_err());
        assert!(transform(false, b"twelve bytes", &[0; 15], &[0; 12], &[0; 17]).is_err());
        assert!(transform(true, b"twelve bytes", &[0; 16], &[0; 12], &[0; 16]).is_err());
    }
}
