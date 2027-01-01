//! Shared client logic. Host-owned keys remain opaque WebCrypto and provider handles.
use serde_json::{Value, json};
use serotine_core::{auth, protocol};
use sha2::{Digest, Sha512};

pub use protocol::RequestProof;

pub type Result<T> = std::result::Result<T, &'static str>;

/// The payload must be the same JSON value subsequently sent to the relay.
/// The caller must supply a fresh random UUID v4 and current Unix milliseconds.
pub fn signing_text(
    action: &str,
    data: &Value,
    address: &str,
    timestamp: i64,
    nonce: &str,
) -> Result<String> {
    if action.is_empty()
        || !protocol::public_key(address)
        || !protocol::id(nonce)
        || !(-protocol::MAX_SAFE_INTEGER..=protocol::MAX_SAFE_INTEGER).contains(&timestamp)
    {
        return Err("invalid request metadata");
    }
    let proof = RequestProof {
        public_key: address.into(),
        timestamp,
        nonce: nonce.into(),
        signature: String::new(),
    };
    Ok(protocol::request_text(action, data, &proof))
}

/// A cryptographic check, NOT authorization, enrollment or nonce consumption.
pub fn verify_proof(action: &str, data: &Value, proof: &RequestProof, now: i64) -> Result<()> {
    if action.is_empty()
        || !(-protocol::MAX_SAFE_INTEGER..=protocol::MAX_SAFE_INTEGER).contains(&now)
    {
        return Err("invalid request metadata");
    }
    auth::verify_request(action, data, proof, now).map_err(|_| "invalid or expired request proof")
}

/// v4 identity binding: validate the exact four fields, canonical base64, and
/// P-256 signature before calculating SHA-512 over the unsigned key tuple.
/// This authenticates an address binding, NOT the PQ key algorithms or a peer.
pub fn authenticated_bundle_id(bundle: &Value, address: &str) -> Result<String> {
    if !protocol::verify_bundle(bundle, address) {
        return Err("invalid address binding");
    }
    let text = protocol::js_json(&json!([
        protocol::SUITE,
        "address binding",
        address,
        bundle["kem"],
        bundle["verification"]
    ]));
    Ok(hex::encode(Sha512::digest(text.as_bytes())))
}

/// An existing pin is immutable. Call only with an authenticated fingerprint.
/// `None` means a successfully read absent record, never a storage failure.
/// The caller owns the lock, compare-and-set, and durable flush.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum PinDecision {
    FirstUse,
    Matches,
}

pub fn check_pin(saved: Option<&str>, authenticated_id: &str) -> Result<PinDecision> {
    if !protocol::lower_hex(authenticated_id, 128) {
        return Err("invalid fingerprint");
    }
    match saved {
        None => Ok(PinDecision::FirstUse),
        Some(prior) if prior == authenticated_id => Ok(PinDecision::Matches),
        Some(_) => Err("different or invalid saved fingerprint"),
    }
}

/// Check the result of a successful, signed `keys:read` after publication.
/// `local_id` must be derived from this device's existing private seeds, not
/// taken from the remote directory. No self-pin is created by this function.
pub fn confirm_readback(
    address: &str,
    local_id: &str,
    readback: &Value,
    saved_pin: Option<&str>,
) -> Result<()> {
    check_pin(saved_pin, local_id)?;
    let received = authenticated_bundle_id(readback, address)?;
    if received != local_id {
        return Err("relay binding differs from local device");
    }
    Ok(())
}

/// Read-only identity restore planning. Inputs are metadata from identities
/// that the host has already authenticated (including their P-256 key pairs
/// and the canonical 64-byte `serotinePQ` extension, when present).
/// No key bytes are copied through the WASM boundary.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum SeedSource {
    Backup,
    SameOwnerSaved,
    NeedsFreshSeed,
}

pub fn restore_seed_source(
    owner: &str,
    backup_has_seed: bool,
    saved_owner: Option<&str>,
    saved_has_seed: bool,
    self_pin: Option<&str>,
) -> Result<SeedSource> {
    if !protocol::public_key(owner)
        || saved_owner.is_some_and(|s| !protocol::public_key(s))
        || (saved_has_seed && saved_owner.is_none())
        || self_pin.is_some_and(|p| !protocol::lower_hex(p, 128))
    {
        return Err("invalid restore metadata");
    }
    if backup_has_seed {
        return Ok(SeedSource::Backup);
    }
    if saved_owner == Some(owner) && saved_has_seed {
        return Ok(SeedSource::SameOwnerSaved);
    }
    if self_pin.is_some() {
        return Err("enrolled identity requires its upgraded backup");
    }
    Ok(SeedSource::NeedsFreshSeed)
}

/// Run AFTER the existing v4 provider expands the selected seed locally and
/// signs the resulting bundle, BEFORE committing any identity or history.
/// FirstUse here is NOT permission to overwrite a directory binding.
pub fn check_restore_bundle(owner: &str, bundle: &Value, pin: Option<&str>) -> Result<PinDecision> {
    check_pin(pin, &authenticated_bundle_id(bundle, owner)?)
}

/// Existing legacy IndexedDB owner namespace and composite key; also suitable
/// for a native storage adapter. Keep the key opaque and do not scan a shared DB.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LegacyMessageKey {
    owner: String,
    peer: String,
    sender: String,
    id: String,
}

impl LegacyMessageKey {
    pub fn new(owner: &str, peer: &str, sender: &str, id: &str) -> Result<Self> {
        if !protocol::public_key(owner)
            || !protocol::public_key(peer)
            || !protocol::public_key(sender)
            || (sender != owner && sender != peer)
            || id.is_empty()
            || id.encode_utf16().count() > 160
        {
            return Err("invalid owner-scoped message key");
        }
        Ok(Self {
            owner: owner.into(),
            peer: peer.into(),
            sender: sender.into(),
            id: id.into(),
        })
    }

    pub fn owner(&self) -> &str {
        &self.owner
    }
    pub fn database_name(&self) -> String {
        format!("serotine-messages:{}", self.owner)
    }
    pub fn parts(&self) -> [&str; 3] {
        [&self.peer, &self.sender, &self.id]
    }
}

/// Native adapter contract for a read-only legacy row. Storage errors MUST NOT
/// be returned as absence. The host still handles deletion markers/preferences.
pub trait LegacyHistoryReader {
    type Error;
    fn read(&self, key: &LegacyMessageKey) -> std::result::Result<Option<Value>, Self::Error>;
}

#[cfg(not(target_arch = "wasm32"))]
pub mod native;
#[cfg(target_arch = "wasm32")]
mod wasm;

#[cfg(target_arch = "wasm32")]
mod browser;
pub mod events;
pub mod formatting;
pub mod history;
pub mod mentions;
pub mod packet;

#[cfg(target_arch = "wasm32")]
mod envelope;
#[cfg(target_arch = "wasm32")]
mod keys;
pub mod model;
pub mod relay;
pub mod validation;

#[path = "../../native/rust-host/policy.rs"]
pub mod host_policy;
pub mod media;
pub mod signaling;
#[cfg(target_arch = "wasm32")]
mod ui;
#[cfg(feature = "v5-preview")]
pub mod v5;

#[cfg(feature = "v5-preview")]
pub mod recovery;

pub mod assistant;
pub mod community;
#[cfg(all(feature = "v5-preview", target_arch = "wasm32"))]
mod dispatch;
#[cfg(any(feature = "v5-preview", test))]
pub mod roster;

#[cfg(any(feature = "v5-preview", test))]
pub mod directory;

#[cfg(all(feature = "v5-preview", target_arch = "wasm32"))]
mod vault;

pub mod profile;

pub mod pairing;
pub mod preferences;
