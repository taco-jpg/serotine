//! Attachment descriptors, preview policy, signed-event fanout and the v1
//! chunk format. File keys and read capabilities stay on the host.
use crate::protocol::{self, hash, id, integer, lower_hex, n, s};
use serde_json::{Value as V, json};
use serotine_core::files::{self, FILE_UPLOAD_CHUNK_BYTES as PART, MAX_FILE_UPLOAD_BYTES as MAX};

pub const CHUNK: i64 = 30 * 1024;
const MIB: i64 = 1024 * 1024;
const LEGACY_MAX: i64 = 50 * MIB;
const PQ_OVERHEAD: i64 = 18_000;

pub fn legacy_limit(count: usize, group: &str) -> i64 {
    if !(1..=20).contains(&count) || group.len() > 60_000 {
        return 0;
    }
    let fanout = (count as i64 - 1).max(1);
    let plain = 4096 + group.len() as i64 + CHUNK * 4 / 3;
    let packet = 4 * ((plain + 16 + 2) / 3) + PQ_OVERHEAD;
    if plain > 60_000 || packet > protocol::MAX_EVENT_PACKET_LENGTH as i64 {
        return 0;
    }
    let pieces = (protocol::MAX_RETAINED_EVENT_COUNT / fanout)
        .min(protocol::MAX_RETAINED_EVENT_BYTES / (fanout * packet))
        - 1;
    LEGACY_MAX.min(pieces.max(0) * CHUNK / MIB * MIB)
}

pub fn filename(name: &str) -> String {
    let leaf = name
        .rsplit(['/', '\\'])
        .next()
        .filter(|v| !v.is_empty())
        .unwrap_or("attachment");
    let printable:String=leaf.chars().map(|c|if c.is_control()||matches!(c,'\u{200e}'|'\u{200f}'|'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'<'|'>'|':'|'"'|'|'|'?'|'*'){'_'}else{c}).collect();
    let mut units = 0;
    let clean: String = printable
        .trim_matches(|c: char| c == '.' || c.is_whitespace() || c == '\u{feff}')
        .chars()
        .take_while(|c| {
            units += c.len_utf16();
            units <= 160
        })
        .collect();
    let base = clean.split('.').next().unwrap_or("").to_ascii_lowercase();
    let device = matches!(base.as_str(), "con" | "prn" | "aux" | "nul")
        || matches!(
            base.as_bytes(),
            [b'c', b'o', b'm', b'1'..=b'9'] | [b'l', b'p', b't', b'1'..=b'9']
        );
    if clean.is_empty() {
        "attachment-file".into()
    } else if device {
        format!("attachment-{clean}")
    } else {
        clean
    }
}
pub fn mime(input: &str) -> String {
    let bare = input
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let token = |v: &str| {
        v.as_bytes().first().is_some_and(u8::is_ascii_alphanumeric)
            && v.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"!#$&^_.+-".contains(&b))
    };
    if bare.len() <= 100
        && bare
            .split_once('/')
            .is_some_and(|(a, b)| token(a) && token(b))
    {
        bare
    } else {
        "application/octet-stream".into()
    }
}
pub fn preview(value: &str) -> Option<&'static str> {
    match value {
        "image/png" | "image/jpeg" | "image/gif" | "image/webp" | "image/avif" => Some("image"),
        "audio/webm" | "audio/ogg" | "audio/mpeg" | "audio/mp4" | "audio/wav" | "audio/x-wav"
        | "audio/aac" | "audio/flac" => Some("audio"),
        "video/mp4" | "video/webm" | "video/ogg" | "video/quicktime" => Some("video"),
        _ => None,
    }
}

fn upload_id(value: &str) -> bool {
    value.len() == 36
        && value.bytes().enumerate().all(|(i, b)| {
            if matches!(i, 8 | 13 | 18 | 23) {
                b == b'-'
            } else {
                b.is_ascii_digit() || (b'a'..=b'f').contains(&b)
            }
        })
}
pub fn valid_descriptor(meta: &V) -> bool {
    let Some(size) = integer(&meta["size"]) else {
        return false;
    };
    let key = s(meta, "id");
    let name = s(meta, "name");
    let chunks = n(meta, "chunks");
    if !(0..=MAX).contains(&size)
        || !(1..=100).contains(&key.len())
        || !key
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_-".contains(&b))
        || name.is_empty()
        || name.encode_utf16().count() > 160
        || mime(s(meta, "mime")) != s(meta, "mime")
        || !hash(s(meta, "sha256"))
        || !matches!(s(meta, "kind"), "voice" | "file")
        || meta
            .get("duration")
            .is_some_and(|v| !v.as_f64().is_some_and(|x| (0.0..=3600.0).contains(&x)))
    {
        return false;
    }
    let Some(remote) = meta.get("remote") else {
        return size <= LEGACY_MAX && chunks == ((size + CHUNK - 1) / CHUNK).max(1);
    };
    size > 0
        && upload_id(key)
        && remote["version"] == 1
        && n(remote, "chunkBytes") == PART
        && chunks == files::chunk_count(size)
        && lower_hex(s(remote, "ivPrefix"), 16)
        && remote["secretsValid"] == true
        && remote
            .get("messageId")
            .is_none_or(|x| x.as_str().is_some_and(id))
        && remote
            .get("expiresAt")
            .is_none_or(|v| integer(v).is_some_and(|t| (1..=8_640_000_000_000_000).contains(&t)))
        && remote["hashes"].as_array().is_some_and(|a| {
            a.len() == chunks as usize && a.iter().all(|h| h.as_str().is_some_and(hash))
        })
}

pub fn receipt(v: &V, upload: &str, status: &str) -> Option<i64> {
    (v["uploadId"] == upload
        && v["status"] == status
        && matches!(status, "staged" | "ready" | "published"))
    .then(|| n(v, "expiresAt"))
    .filter(|t| (1..=8_640_000_000_000_000).contains(t))
}

pub struct Chunk {
    pub iv: [u8; 12],
    pub aad: String,
    pub bytes: usize,
}
pub fn chunk(upload: &str, size: i64, chunks: i64, index: i64, prefix: &str) -> Option<Chunk> {
    if !upload_id(upload)
        || !(1..=MAX).contains(&size)
        || chunks != files::chunk_count(size)
        || !(0..chunks).contains(&index)
        || !lower_hex(prefix, 16)
    {
        return None;
    }
    let mut iv = [0u8; 12];
    hex::decode_to_slice(prefix, &mut iv[..8]).ok()?;
    iv[8..].copy_from_slice(&(index as u32).to_be_bytes());
    let aad = protocol::js_json(&json!(["serotine-file-v1", upload, size, chunks, index]));
    Some(Chunk {
        iv,
        aad,
        bytes: files::chunk_size(size, index) as usize,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    const UPLOAD: &str = "aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa";
    #[test]
    fn bounded_authenticated_chunks() {
        let c = chunk(UPLOAD, PART + 9, 2, 1, "aabbccdd01234567").unwrap();
        assert_eq!(hex::encode(c.iv), "aabbccdd0123456700000001");
        assert_eq!(
            c.aad,
            format!(r#"["serotine-file-v1","{UPLOAD}",4194313,2,1]"#)
        );
        assert_eq!(c.bytes, 25);
        assert!(chunk(UPLOAD, PART + 9, 2, 2, "aabbccdd01234567").is_none());
        assert!(chunk(UPLOAD, PART + 9, 1, 0, "aabbccdd01234567").is_none());
        assert!(chunk(UPLOAD, MAX, 256, 255, "aabbccdd01234567").is_some());
    }
    #[test]
    fn active_content_is_download_only() {
        assert_eq!(filename("a/b/CON.exe"), "attachment-CON.exe");
        assert_eq!(filename("..\\a\u{202e}b.txt"), "a_b.txt");
        assert_eq!(filename(&"🙂".repeat(100)).chars().count(), 80);
        assert_eq!(preview(&mime("image/svg+xml")), None);
        assert_eq!(preview(&mime(" AUDIO/WAV ;codecs=1")), Some("audio"));
    }
}
