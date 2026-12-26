//! Short-lived, signed setup for Force P2P. No conversation data enters this store.
use crate::{
    Context, Error, Result,
    calls::{self, number, strv},
    protocol::{self, RequestProof},
    storage::{execute, first, rows},
};
use regex::Regex;
use serde_json::{Value, json};
use std::sync::OnceLock;
pub const SIGNAL_TTL_MS: i64 = 60_000;

pub fn valid_sdp(value: &str) -> bool {
    if value.encode_utf16().count() > 16_384 || !value.starts_with("v=0\r\n") {
        return false;
    }
    static MEDIA: OnceLock<Regex> = OnceLock::new();
    static BASE: OnceLock<Regex> = OnceLock::new();
    static ATTR: OnceLock<Regex> = OnceLock::new();
    static CANDIDATE: OnceLock<Regex> = OnceLock::new();
    let media = MEDIA.get_or_init(|| {
        Regex::new(r"^m=application [0-9]+ UDP/DTLS/SCTP webrtc-datachannel$").unwrap()
    });
    let base=BASE.get_or_init(||Regex::new(r"^(v=0|o=\S+ [0-9]+ [0-9]+ IN IP[46] \S+|s=-|t=0 0|c=IN IP[46] \S+|m=application [0-9]+ UDP/DTLS/SCTP webrtc-datachannel)$").unwrap());
    let attr=ATTR.get_or_init(||Regex::new(r"^a=(group:BUNDLE [A-Za-z0-9_ -]+|msid-semantic: ?WMS(?: [A-Za-z0-9_*-]+)?|extmap-allow-mixed|ice-ufrag:[A-Za-z0-9_+/]+|ice-pwd:[A-Za-z0-9_+/]+|ice-options:[A-Za-z0-9_ -]+|fingerprint:sha-256 [A-Fa-f0-9:]+|setup:(?:actpass|active|passive)|mid:[A-Za-z0-9_-]+|sctp-port:[0-9]+|sctpmap:[0-9]+ webrtc-datachannel [0-9]+|(?:max-message-size):[0-9]+|end-of-candidates)$").unwrap());
    let candidate=CANDIDATE.get_or_init(||Regex::new(r"^a=candidate:[A-Za-z0-9_+/]+ [0-9]+ (?:udp|tcp|UDP|TCP) [0-9]+ [A-Za-z0-9_.:%-]+ [0-9]+ typ (?:host|srflx|prflx)(?: [A-Za-z0-9_.:%/-]+)*$").unwrap());
    let lines: Vec<_> = value
        .trim()
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l))
        .collect();
    lines.iter().filter(|l| l.starts_with("m=")).count() == 1
        && lines.iter().any(|l| media.is_match(l))
        && lines
            .iter()
            .all(|l| base.is_match(l) || attr.is_match(l) || candidate.is_match(l))
}
pub fn signal_text(s: &Value) -> String {
    protocol::js_json(&json!([
        "serotine:direct:v1",
        s["policy"],
        s["session"],
        s["sender"],
        s["recipient"],
        s["kind"],
        s["timestamp"],
        s["expiresAt"],
        s["sdp"]
    ]))
}
pub fn valid_signal(s: &Value, now: i64) -> bool {
    if !protocol::exact(
        s,
        &[
            "version",
            "policy",
            "session",
            "sender",
            "recipient",
            "kind",
            "timestamp",
            "expiresAt",
            "signature",
        ],
        &["sdp"],
    ) || s["version"] != 1
        || s["policy"] != "direct-only"
        || !protocol::id(strv(&s["session"]))
        || !protocol::public_key(strv(&s["sender"]))
        || !protocol::public_key(strv(&s["recipient"]))
        || s["sender"] == s["recipient"]
        || !matches!(strv(&s["kind"]), "offer" | "answer" | "close")
        || protocol::integer(&s["timestamp"]).is_none()
        || protocol::integer(&s["expiresAt"]).is_none()
    {
        return false;
    }
    let timestamp = number(&s["timestamp"]);
    let expires = number(&s["expiresAt"]);
    if timestamp > now + 30_000
        || expires <= now
        || expires - timestamp > SIGNAL_TTL_MS
        || expires <= timestamp
        || if s["kind"] == "close" {
            s.get("sdp").is_some()
        } else {
            s["sdp"].as_str().is_none_or(|v| !valid_sdp(v))
        }
    {
        return false;
    }
    protocol::verify_signature(&signal_text(s), strv(&s["signature"]), strv(&s["sender"]))
}
pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    data: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    if !data.is_object()
        || !matches!(action, "direct:signal" | "direct:poll")
        || data.as_object().map_or(0, |v| v.len()) != 1
    {
        return Err(Error::bad("Invalid direct setup request."));
    }
    if action == "direct:signal"
        && (!valid_signal(&data["signal"], ctx.now)
            || strv(&data["signal"]["sender"]) != proof.public_key)
    {
        return Err(Error::bad("Invalid signed direct setup."));
    }
    if action == "direct:poll"
        && data["peers"]
            .as_array()
            .is_none_or(|v| v.len() > 100 || v.iter().any(|p| !protocol::public_key(strv(p))))
    {
        return Err(Error::bad("Invalid direct contacts."));
    }
    calls::authorize(ctx, action, data, proof).await?;
    execute(
        ctx.db,
        "DELETE FROM DirectSignal WHERE expiresAt <= ?",
        vec![json!(ctx.now)],
    )
    .await?;
    if action == "direct:poll" {
        let found=rows(ctx.db,"SELECT value FROM DirectSignal WHERE recipient = ? AND expiresAt > ? AND sender IN (SELECT value FROM json_each(?)) ORDER BY expiresAt LIMIT 64",vec![json!(proof.public_key),json!(ctx.now),json!(protocol::js_json(&data["peers"]))]).await?;
        let mut signals = Vec::with_capacity(found.len());
        for row in found {
            signals.push(
                serde_json::from_str::<Value>(strv(&row["value"])).map_err(|_| {
                    Error::unavailable(
                        "Direct setup is unavailable. No conversation content was relayed.",
                    )
                })?,
            );
        }
        return Ok(json!({"success":true,"signals":signals}));
    }
    let s = &data["signal"];
    if first(
        ctx.db,
        "SELECT 1 FROM RetiredIdentity WHERE publicKey = ?",
        vec![s["recipient"].clone()],
    )
    .await?
    .is_some()
    {
        return Err(Error::new(403, "This contact's identity has been retired."));
    }
    let result=execute(ctx.db,"INSERT OR IGNORE INTO DirectSignal(sender,recipient,session,kind,value,expiresAt) SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM DirectSignal WHERE sender = ?) < 16 AND (SELECT COUNT(*) FROM DirectSignal WHERE recipient = ?) < 64",
        vec![s["sender"].clone(),s["recipient"].clone(),s["session"].clone(),s["kind"].clone(),json!(protocol::js_json(s)),s["expiresAt"].clone(),s["sender"].clone(),s["recipient"].clone()]).await?;
    if result != 1 {
        return Err(Error::new(
            429,
            "Direct setup is busy. Wait a minute before reconnecting.",
        ));
    }
    Ok(json!({"success":true}))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn base() -> String {
        "v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\nc=IN IP4 0.0.0.0\r\na=mid:0\r\na=sctp-port:5000\r\n".to_owned()
    }
    #[test]
    fn only_datachannel_and_direct_candidate_sdp_is_accepted() {
        assert!(valid_sdp(&base()));
        assert!(valid_sdp(
            &(base() + "a=candidate:1 1 UDP 2130706431 192.0.2.1 5000 typ host\r\n")
        ));
        assert!(!valid_sdp(
            &(base() + "a=candidate:1 1 UDP 2130706431 192.0.2.1 5000 typ relay\r\n")
        ));
        assert!(!valid_sdp(
            &(base() + "m=audio 9 UDP/TLS/RTP/SAVPF 111\r\n")
        ));
        assert!(!valid_sdp(&(base() + "a=unrecognized:payload\r\n")));
    }
    #[test]
    fn signature_input_matches_existing_order() {
        let s = json!({"policy":"direct-only","session":"id","sender":"alice","recipient":"bob","kind":"close","timestamp":1,"expiresAt":2});
        assert_eq!(
            signal_text(&s),
            r#"["serotine:direct:v1","direct-only","id","alice","bob","close",1,2,null]"#
        );
    }
}

#[cfg(test)]
mod lifecycle_tests {
    use super::*;
    use crate::calls::test_support::*;
    use futures::executor::block_on;
    #[test]
    fn signed_direct_setup_is_bounded_filtered_and_transient() {
        block_on(async {
            let db = Db::new().await;
            let config = crate::Config::default();
            let ctx = context(&db, &config);
            let a = Identity::new(1);
            let b = Identity::new(2);
            let sdp = "v=0\r\no=- 1 2 IN IP4 0.0.0.0\r\ns=-\r\nt=0 0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\na=sctp-port:5000\r\n";
            let mut signal = json!({"version":1,"policy":"direct-only","session":uid(900),"sender":a.public,"recipient":b.public,"kind":"offer","timestamp":NOW,"expiresAt":NOW+60_000,"sdp":sdp});
            signal["signature"] = json!(a.sign(&signal_text(&signal)));
            assert!(valid_signal(&signal, NOW));
            let data = json!({"signal":signal});
            let proof = a.proof("direct:signal", &data, NOW);
            handle(&ctx, "direct:signal", &data, &proof).await.unwrap();
            let empty = json!({"peers":[]});
            let result = handle(
                &ctx,
                "direct:poll",
                &empty,
                &b.proof("direct:poll", &empty, NOW),
            )
            .await
            .unwrap();
            assert!(result["signals"].as_array().unwrap().is_empty());
            let requested = json!({"peers":[a.public]});
            let result = handle(
                &ctx,
                "direct:poll",
                &requested,
                &b.proof("direct:poll", &requested, NOW),
            )
            .await
            .unwrap();
            assert_eq!(result["signals"].as_array().unwrap().len(), 1);
            assert_eq!(result["signals"][0], signal);
            let later = Context {
                now: NOW + 60_001,
                ..context(&db, &config)
            };
            let result = handle(
                &later,
                "direct:poll",
                &requested,
                &b.proof("direct:poll", &requested, later.now),
            )
            .await
            .unwrap();
            assert!(result["signals"].as_array().unwrap().is_empty());
        });
    }
}
