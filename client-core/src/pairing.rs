//! Out-of-band setup and ordered encrypted frames for the direct data channel.
//! No discovery address is read from the signed setup code.
use base64::{Engine, engine::general_purpose::URL_SAFE};
use serde_json::{Value, json};
use serotine_core::{direct, protocol};

const PREFIX: &str = "serotine-link-1.";
const MAX_CODE: usize = 32_768;
// Keep identical to 90_000 + PQ_PACKET_OVERHEAD in the v4 host.
const MAX_PACKET: usize = 108_000;
const TOO_LARGE: &str = "This direct event exceeds the supported bound.";
const BAD_FRAME: &str = "Invalid direct frame.";
const INTERLEAVED: &str = "Interleaved or oversized direct event rejected.";
const BAD_CODE: &str = "Invalid or expired code. Check the contact and ask for a fresh code.";

pub fn encode(signal: &Value) -> crate::Result<String> {
    if signal["kind"] == "close" {
        return Err("Closing a link needs no setup code.");
    }
    if !matches!(signal["kind"].as_str(), Some("offer" | "answer")) {
        return Err(BAD_CODE);
    }
    let json = protocol::js_json(signal);
    // Browser btoa/atob map individual code points to bytes, not UTF-8.
    let bytes = json
        .chars()
        .map(|c| u8::try_from(c).map_err(|_| BAD_CODE))
        .collect::<crate::Result<Vec<u8>>>()?;
    if bytes.len().div_ceil(3) * 4 + PREFIX.len() > MAX_CODE {
        return Err("The setup code is too large.");
    }
    Ok(format!("{PREFIX}{}", URL_SAFE.encode(bytes)))
}
pub fn decode(input: &str, peer: &str, owner: &str, now: i64) -> crate::Result<String> {
    if input.encode_utf16().count() > MAX_CODE {
        return Err(BAD_CODE);
    }
    let code =
        input.trim_matches(|c: char| (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}');
    let raw = URL_SAFE
        .decode(code.strip_prefix(PREFIX).ok_or(BAD_CODE)?)
        .map_err(|_| BAD_CODE)?;
    let text: String = raw.into_iter().map(char::from).collect();
    let signal: Value = serde_json::from_str(&text).map_err(|_| BAD_CODE)?;
    if signal["sender"] != peer
        || signal["recipient"] != owner
        || encode(&signal).ok().as_deref() != Some(code)
        || !direct::valid_signal(&signal, now)
    {
        return Err(BAD_CODE);
    }
    Ok(text)
}
pub fn discovery(value: &str) -> crate::Result<String> {
    const INVALID: &str = "Enter a STUN hostname and port, or leave the field empty.";
    if value.is_empty() {
        return Ok(String::new());
    }
    let (host, port) = value.split_once(':').ok_or(INVALID)?;
    if host.len() > 253
        || !host.contains('.')
        || host.split('.').any(|s| {
            s.is_empty()
                || s.len() > 63
                || s.starts_with('-')
                || s.ends_with('-')
                || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        })
        || port.starts_with('0')
        || !port.bytes().all(|b| b.is_ascii_digit())
        || port.parse::<u16>().is_err()
    {
        return Err(INVALID);
    }
    Ok(format!("stun:{value}"))
}

pub fn split(id: &str, ciphertext: &str, max_size: usize) -> crate::Result<Vec<String>> {
    let size = 8000.min(max_size / 2);
    if size < 512
        || ciphertext.is_empty()
        || ciphertext.len() > MAX_PACKET
        || !ciphertext.is_ascii()
        || id.encode_utf16().count() > 100
    {
        return Err(TOO_LARGE);
    }
    let count = ciphertext.len().div_ceil(size);
    (0..count)
        .map(|index| {
            let data = &ciphertext[index * size..((index + 1) * size).min(ciphertext.len())];
            let wire = json!({"id":id,"index":index,"count":count,"data":data}).to_string();
            if wire.len() > max_size.min(16_384) {
                return Err("The peer's data-channel message limit is too small.");
            }
            Ok(wire)
        })
        .collect()
}

#[derive(Default)]
pub struct Assembly {
    id: String,
    count: usize,
    next: usize,
    data: String,
}
impl Assembly {
    pub fn append(&mut self, wire: &str) -> crate::Result<Option<String>> {
        if wire.encode_utf16().count() > 16_384 {
            return Err(BAD_FRAME);
        }
        let frame: Value = serde_json::from_str(wire).map_err(|_| BAD_FRAME)?;
        let id = frame["id"].as_str().ok_or(BAD_FRAME)?;
        let data = frame["data"].as_str().ok_or(BAD_FRAME)?;
        let integer = |k: &str| {
            protocol::integer(&frame[k])
                .and_then(|n| usize::try_from(n).ok())
                .ok_or(BAD_FRAME)
        };
        let count = integer("count")?;
        let index = integer("index")?;
        if !protocol::exact(&frame, &["id", "count", "index", "data"], &[])
            || id.encode_utf16().count() > 100
            || count == 0
            || count > MAX_PACKET.div_ceil(512)
            || index >= count
            || data.len() > 8000
            || !data.is_ascii()
        {
            return Err(BAD_FRAME);
        }
        if index != self.next
            || (self.next > 0 && (self.id != id || self.count != count))
            || self.data.len() + data.len() > MAX_PACKET
        {
            return Err(INTERLEAVED);
        }
        if self.next == 0 {
            self.id = id.to_owned();
            self.count = count
        }
        self.data.push_str(data);
        self.next += 1;
        if self.next != self.count {
            return Ok(None);
        }
        Ok(Some(std::mem::take(self).data))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn discovery_is_optional_and_stun_only() {
        assert_eq!(discovery("").unwrap(), "");
        assert_eq!(discovery("a-b.test:65535").unwrap(), "stun:a-b.test:65535");
        for v in [
            "turn:x.y:3478",
            "x.y:65536",
            "x.y:0",
            "a.-y:99",
            "a..b:4",
            "a.b:05",
            "u@a.b:6",
            "a.b/abc:1",
            "a.b:+9",
            "a.b:",
            "a.b:9:",
        ] {
            assert!(discovery(v).is_err())
        }
    }
    #[test]
    fn bound_and_order() {
        let packet = "a".repeat(MAX_PACKET);
        let mut assembly = Assembly::default();
        for limit in [1024, 2048, 16000, 65536] {
            let frames = split("a", &packet, limit).unwrap();
            for (i, wire) in frames.iter().enumerate() {
                assert!(wire.len() <= limit);
                let got = assembly.append(wire).unwrap();
                if i + 1 == frames.len() {
                    assert_eq!(got.as_ref(), Some(&packet))
                } else {
                    assert!(got.is_none())
                }
            }
        }
        assert!(split("x", &"a".repeat(MAX_PACKET + 1), 16384).is_err());
        assert!(split("x", "a", 1023).is_err());
        let frames = split("a", &packet, 16384).unwrap();
        assert_eq!(assembly.append(&frames[1]), Err(INTERLEAVED));
        assert_eq!(assembly.append(&frames[0]), Ok(None));
        assert_eq!(assembly.append(&frames[0]), Err(INTERLEAVED));
        assert_eq!(
            assembly.append(&frames[1].replace("\"a\"", "\"b\"")),
            Err(INTERLEAVED)
        );
        assert_eq!(
            assembly.append(r#"{"id":"x","index":1,"count":2,"data":"x","extra":1}"#),
            Err(BAD_FRAME)
        );
    }
    #[test]
    fn cumulative_limit_covers_arbitrary_pieces() {
        let mut a = Assembly::default();
        for i in 0..14 {
            let input = json!({"id":"x","index":i,"count":14,"data":"b".repeat(8000)}).to_string();
            assert_eq!(
                a.append(&input),
                if i == 13 { Err(INTERLEAVED) } else { Ok(None) }
            );
        }
    }
}
