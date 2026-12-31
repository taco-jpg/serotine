//! ECDSA request authentication, replay protection, and permanent retirement.
use crate::{
    Context, Error, Result,
    protocol::{self, AUTH_WINDOW_MS, MAX_SAFE_INTEGER, RequestProof},
    storage::{execute, first},
};
use p256::ecdsa::{Signature, VerifyingKey, signature::Verifier};
use serde_json::{Value, json};

pub const RETIRED_IDENTITY: &str = "This identity has been permanently retired. Use your new address; old backups and linked devices cannot access this relay.";
pub const RETIRED_RECIPIENT: &str =
    "This contact's address has been permanently retired. Ask them for their new address.";
pub const MALFORMED_PROOF: &str = "Identity verification failed because the request was incomplete or invalid. Reload Serotine and retry.";
pub const INVALID_SIGNATURE: &str = "Identity verification failed because the request signature could not be verified. Reload Serotine and retry. If this continues, keep your browser data and report this error.";

pub fn verify_signature(address: &str, signature: &[u8], text: &[u8]) -> bool {
    let Ok(raw) = hex::decode(address) else {
        return false;
    };
    let Ok(key) = VerifyingKey::from_sec1_bytes(&raw) else {
        return false;
    };
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    key.verify(text, &signature).is_ok()
}
pub fn proof_shape(proof: &RequestProof) -> bool {
    protocol::public_key(&proof.public_key)
        && protocol::id(&proof.nonce)
        && (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&proof.timestamp)
        && protocol::lower_hex(&proof.signature, 128)
}
pub fn verify_request(action: &str, data: &Value, proof: &RequestProof, now: i64) -> Result<()> {
    if !proof_shape(proof) {
        return Err(Error::new(401, MALFORMED_PROOF));
    }
    let signature =
        hex::decode(&proof.signature).map_err(|_| Error::new(401, INVALID_SIGNATURE))?;
    let signed = protocol::request_text(action, data, proof);
    if !verify_signature(&proof.public_key, &signature, signed.as_bytes()) {
        return Err(Error::new(401, INVALID_SIGNATURE));
    }
    // Do not diagnose a clock error until the signed timestamp is authenticated.
    let difference = now.saturating_sub(proof.timestamp);
    if difference.abs() <= AUTH_WINDOW_MS {
        return Ok(());
    }
    let minutes = ((difference.abs() + 30_000) / 60_000).max(1);
    let hours = minutes / 60;
    let remainder = minutes % 60;
    let duration = if hours > 0 {
        let mut text = format!("{} {}", hours, if hours == 1 { "hour" } else { "hours" });
        if remainder > 0 {
            text.push_str(&format!(
                " {} {}",
                remainder,
                if remainder == 1 { "minute" } else { "minutes" }
            ));
        }
        text
    } else {
        format!(
            "{} {}",
            minutes,
            if minutes == 1 { "minute" } else { "minutes" }
        )
    };
    Err(Error::new(
        401,
        if difference > 0 {
            format!(
                "Your signed request timestamp is about {duration} behind the server, so this request expired. Reconnect and retry. If this continues, turn on automatic date and time, then reload Serotine."
            )
        } else {
            format!(
                "Your signed request timestamp is about {duration} ahead of the server. Turn on automatic date and time, then reload Serotine and retry."
            )
        },
    ))
}
pub async fn require_active(ctx: &Context<'_>, peer: &str, recipient: bool) -> Result<()> {
    if first(
        ctx.db,
        "SELECT publicKey FROM RetiredIdentity WHERE publicKey = ?",
        vec![json!(peer)],
    )
    .await?
    .is_some()
    {
        return Err(Error::new(
            403,
            if recipient {
                RETIRED_RECIPIENT
            } else {
                RETIRED_IDENTITY
            },
        ));
    }
    Ok(())
}
pub async fn authorize(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<()> {
    verify_request(action, data, proof, ctx.now)?;
    if action != "identity:retire" {
        require_active(ctx, &proof.public_key, false).await?;
    }
    execute(
        ctx.db,
        "DELETE FROM RequestNonce WHERE expiresAt < ?",
        vec![json!(ctx.now)],
    )
    .await?;
    let changed = execute(ctx.db,"INSERT OR IGNORE INTO RequestNonce (publicKey, nonce, action, expiresAt) VALUES (?, ?, ?, ?)",
        vec![json!(proof.public_key),json!(proof.nonce),json!(action),json!(ctx.now.max(proof.timestamp)+AUTH_WINDOW_MS)]).await?;
    if changed != 1 {
        return Err(Error::new(
            409,
            "This request was already used. Please retry.",
        ));
    }
    Ok(())
}
pub async fn limit_writes(
    ctx: &Context<'_>,
    proof: &RequestProof,
    action: &str,
    limit: i64,
) -> Result<()> {
    let row = first(ctx.db,"SELECT COUNT(*) AS count FROM RequestNonce WHERE publicKey = ? AND action = ? AND expiresAt > ?",
        vec![json!(proof.public_key),json!(action),json!(ctx.now)]).await?;
    if row.as_ref().map(|r| protocol::n(r, "count")).unwrap_or(0) > limit {
        return Err(
            Error::new(429, "Too many requests. Wait a minute and try again.")
                .with_retry((AUTH_WINDOW_MS + 1000) as u64),
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::{SigningKey, signature::Signer};
    #[test]
    fn verifies_original_browser_wire_and_authenticates_clock_diagnostics() {
        let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
        let public = hex::encode(key.verifying_key().to_encoded_point(false).as_bytes());
        let data: Value = serde_json::from_str(r#"{"z":1,"a":"a\nb"}"#).unwrap();
        let mut proof = RequestProof {
            public_key: public,
            timestamp: 100_000,
            nonce: "7eadb399-d7bc-4877-9cd9-c684e8463d8b".into(),
            signature: String::new(),
        };
        let signature: Signature =
            key.sign(protocol::request_text("event:sync", &data, &proof).as_bytes());
        proof.signature = hex::encode(signature.to_bytes());
        assert!(verify_request("event:sync", &data, &proof, 100_000).is_ok());
        assert!(verify_request("event:sync", &data, &proof, 160_000).is_ok());
        assert!(
            verify_request("event:sync", &data, &proof, 160_001)
                .unwrap_err()
                .message
                .contains("behind the server")
        );
        assert!(
            verify_request("event:send", &data, &proof, 160_001)
                .unwrap_err()
                .message
                .contains("signature")
        );
        assert!(verify_request("event:sync", &json!({"a":"a\nb","z":1}), &proof, 100_000).is_err());
    }
}
