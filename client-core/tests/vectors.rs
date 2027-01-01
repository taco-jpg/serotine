use p256::ecdsa::SigningKey;
use serde_json::{Value, json};
use serotine_client_compat::*;

fn fixture() -> Value {
    serde_json::from_str(include_str!("vector.json")).unwrap()
}

#[test]
fn browser_request_vector_and_native_proof() {
    let v = fixture();
    let proof: RequestProof = serde_json::from_value(v["proof"].clone()).unwrap();
    let action = v["action"].as_str().unwrap();
    let data = &v["payload"];
    assert_eq!(
        signing_text(
            action,
            data,
            &proof.public_key,
            proof.timestamp,
            &proof.nonce
        )
        .unwrap(),
        v["requestText"].as_str().unwrap()
    );
    assert!(verify_proof(action, data, &proof, proof.timestamp).is_ok());
    assert!(verify_proof(action, data, &proof, proof.timestamp + 60_000).is_ok());
    assert!(verify_proof(action, data, &proof, proof.timestamp + 60_001).is_err());
    assert!(verify_proof(action, data, &proof, proof.timestamp - 60_001).is_err());
    assert!(verify_proof("event:send", data, &proof, proof.timestamp).is_err());
    let mut changed = data.clone();
    changed["a"] = json!("tampered");
    assert!(verify_proof(action, &changed, &proof, proof.timestamp).is_err());
    let mut invalid = proof.clone();
    invalid.nonce = "not-a-uuid".into();
    assert!(verify_proof(action, data, &invalid, proof.timestamp).is_err());
    // This scalar belongs exclusively to the synthetic public test vector.
    let key = SigningKey::from_slice(&[7u8; 32]).unwrap();
    let native_proof = native::sign_at(
        action,
        data,
        &key,
        &proof.public_key,
        proof.timestamp,
        &proof.nonce,
    )
    .unwrap();
    assert!(verify_proof(action, data, &native_proof, proof.timestamp).is_ok());
    let other = SigningKey::from_slice(&[8u8; 32]).unwrap();
    assert!(
        native::sign_at(
            action,
            data,
            &other,
            &proof.public_key,
            proof.timestamp,
            &proof.nonce
        )
        .is_err()
    );
}

#[test]
fn browser_binding_vector_and_immutable_readback() {
    let v = fixture();
    let bundle = &v["bundle"];
    let address = bundle["address"].as_str().unwrap();
    let id = v["bundleId"].as_str().unwrap();
    assert_eq!(authenticated_bundle_id(bundle, address).unwrap(), id);
    let mut alternate = bundle.clone();
    alternate["binding"] = v["alternateBinding"].clone();
    assert_eq!(authenticated_bundle_id(&alternate, address).unwrap(), id);
    assert!(confirm_readback(address, id, &alternate, Some(id)).is_ok());
    assert!(confirm_readback(address, id, &Value::Null, Some(id)).is_err());
    assert!(confirm_readback(address, &"0".repeat(128), bundle, None).is_err());
    assert!(confirm_readback(address, id, bundle, Some(&"0".repeat(128))).is_err());
    for field in ["kem", "verification", "binding"] {
        let mut altered = bundle.clone();
        let s = altered[field].as_str().unwrap();
        let first = if s.starts_with('A') { "B" } else { "A" };
        altered[field] = json!(format!("{first}{}", &s[1..]));
        assert!(authenticated_bundle_id(&altered, address).is_err());
    }
    let mut extra = bundle.clone();
    extra["privateKey"] = json!("unexpected");
    assert!(authenticated_bundle_id(&extra, address).is_err());
}

#[test]
fn synthetic_restore_planning_never_replaces_a_pinned_seed() {
    let v = fixture();
    let bundle = &v["bundle"];
    let owner = bundle["address"].as_str().unwrap();
    let id = v["bundleId"].as_str().unwrap();
    let other = hex::encode(
        SigningKey::from_slice(&[8u8; 32])
            .unwrap()
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes(),
    );
    assert_eq!(
        restore_seed_source(owner, true, None, false, Some(id)),
        Ok(SeedSource::Backup)
    );
    assert_eq!(
        restore_seed_source(owner, false, Some(owner), true, Some(id)),
        Ok(SeedSource::SameOwnerSaved)
    );
    assert_eq!(
        restore_seed_source(owner, false, Some(other.as_str()), true, None),
        Ok(SeedSource::NeedsFreshSeed)
    );
    assert!(restore_seed_source(owner, false, Some(other.as_str()), true, Some(id)).is_err());
    assert!(restore_seed_source(owner, false, None, false, Some(id)).is_err());
    assert!(restore_seed_source(owner, true, None, false, Some("corrupt")).is_err());
    assert_eq!(
        check_restore_bundle(owner, bundle, Some(id)),
        Ok(PinDecision::Matches)
    );
    assert!(check_restore_bundle(owner, bundle, Some(&"0".repeat(128))).is_err());
    assert!(check_restore_bundle(&other, bundle, None).is_err());
    assert!(check_pin(Some(""), id).is_err());
    // No prior seed and no pin permits planning a new seed, not publication.
    assert_eq!(
        restore_seed_source(owner, false, None, false, None),
        Ok(SeedSource::NeedsFreshSeed)
    );
}

#[test]
fn owner_scoped_legacy_composite_key_is_unchanged() {
    let v = fixture();
    let owner = v["proof"]["publicKey"].as_str().unwrap();
    let peer = hex::encode(
        SigningKey::from_slice(&[8u8; 32])
            .unwrap()
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes(),
    );
    let other = hex::encode(
        SigningKey::from_slice(&[9u8; 32])
            .unwrap()
            .verifying_key()
            .to_encoded_point(false)
            .as_bytes(),
    );
    let key = LegacyMessageKey::new(owner, &peer, &peer, "old-message").unwrap();
    assert_eq!(key.database_name(), format!("serotine-messages:{owner}"));
    assert_eq!(key.parts(), [peer.as_str(), peer.as_str(), "old-message"]);
    assert!(LegacyMessageKey::new(owner, &peer, &other, "old-message").is_err());
    assert_ne!(
        key,
        LegacyMessageKey::new(&peer, owner, &peer, "old-message").unwrap()
    );
    struct ReadOnly;
    impl LegacyHistoryReader for ReadOnly {
        type Error = &'static str;
        fn read(&self, _: &LegacyMessageKey) -> std::result::Result<Option<Value>, Self::Error> {
            Err("storage unavailable")
        }
    }
    assert_eq!(ReadOnly.read(&key), Err("storage unavailable"));
}
