// Rust -> WebCrypto interoperability: only the synthetic fixture key is used.
use p256::ecdsa::SigningKey;
use serde_json::{Value, json};
use serotine_client_compat::{RequestProof, native};
fn main() {
    let v: Value = serde_json::from_str(include_str!("../tests/vector.json")).unwrap();
    let browser: RequestProof = serde_json::from_value(v["proof"].clone()).unwrap();
    let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let proof = native::sign_at(
        v["action"].as_str().unwrap(),
        &v["payload"],
        &key,
        &browser.public_key,
        browser.timestamp,
        &browser.nonce,
    )
    .unwrap();
    println!(
        "{}",
        json!({"action":v["action"], "payload":v["payload"], "proof":proof})
    );
}
