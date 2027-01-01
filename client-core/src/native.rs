//! Native request signer, using the existing RustCrypto P-256 dependency.
//! The host owns secure key storage, JWK validation and identity selection.
use crate::{RequestProof, Result, signing_text, verify_proof};
use p256::ecdsa::{Signature, SigningKey, signature::Signer};
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};

/// Sign only for the address actually controlled by `key`.
/// No private key is serialized or logged here. Fresh nonce and time are
/// supplied by the OS in the normal entry point.
pub fn create_request_proof(
    action: &str,
    data: &Value,
    key: &SigningKey,
    expected_address: &str,
) -> Result<RequestProof> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| "invalid system clock")?
        .as_millis();
    let timestamp = i64::try_from(millis).map_err(|_| "invalid system clock")?;
    sign_at(
        action,
        data,
        key,
        expected_address,
        timestamp,
        &uuid::Uuid::new_v4().to_string(),
    )
}

/// Explicit metadata entry point for reproducible synthetic interoperability
/// vectors; production callers should use `create_request_proof`.
pub fn sign_at(
    action: &str,
    data: &Value,
    key: &SigningKey,
    expected_address: &str,
    timestamp: i64,
    nonce: &str,
) -> Result<RequestProof> {
    let address = hex::encode(key.verifying_key().to_encoded_point(false).as_bytes());
    if address != expected_address {
        return Err("private key does not control the requested address");
    }
    let text = signing_text(action, data, &address, timestamp, nonce)?;
    let signature: Signature = key.sign(text.as_bytes());
    let proof = RequestProof {
        public_key: address,
        timestamp,
        nonce: nonce.into(),
        signature: hex::encode(signature.to_bytes()),
    };
    verify_proof(action, data, &proof, timestamp)?;
    Ok(proof)
}
