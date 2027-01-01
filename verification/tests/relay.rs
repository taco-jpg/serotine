// Compiled as a test-only child of auth in a disposable copy.
use super::*;
use crate::calls::test_support::{Db, Identity, NOW, context, uid};
use futures::executor::block_on;

#[test]
fn lean_relay_trace() {
    block_on(async {
        let db = Db::new().await;
        let config = crate::Config::default();
        let mut ctx = context(&db, &config);
        let vectors = std::fs::read_to_string(std::env::var("LEAN_VECTORS").unwrap()).unwrap();
        let mut count = 0;
        for row in vectors.lines().filter(|s| s.starts_with("relay ")) {
            let fields: Vec<_> = row.split_whitespace().collect();
            let [
                _,
                now,
                stamp,
                owner,
                nonce,
                action,
                signature,
                accepted,
                expires,
            ] = fields.as_slice()
            else {
                panic!("bad vector {row}")
            };
            let identity = Identity::new(owner.parse().unwrap());
            ctx.now = NOW + now.parse::<i64>().unwrap();
            let data = json!({"synthetic":true});
            let mut proof = identity.proof(action, &data, NOW + stamp.parse::<i64>().unwrap());
            proof.nonce = uid(nonce.parse().unwrap());
            proof.signature = identity.sign(&protocol::request_text(action, &data, &proof));
            let body = if *signature == "true" {
                data
            } else {
                json!({})
            };
            let result = authorize(&ctx, action, &body, &proof).await;
            assert_eq!(result.is_ok(), *accepted == "true", "{row}: {result:?}");
            let actual = first(
                &db,
                "SELECT expiresAt FROM RequestNonce WHERE publicKey=? AND nonce=?",
                vec![json!(identity.public), json!(proof.nonce)],
            )
            .await
            .unwrap()
            .map(|v| v["expiresAt"].as_i64().unwrap() - NOW)
            .unwrap_or(-1);
            assert_eq!(actual, expires.parse::<i64>().unwrap(), "{row}");
            count += 1;
        }
        assert!(count > 0);
        println!("relay: {count} decisions and expiry rows matched");
    });
}
