//! Parse Serotine's existing editor and received-message grammar. Only ASCII
//! delimiters are searched. Offsets always land at Unicode scalar boundaries.
use serde_json::{Value, json};
const TICK: u8 = 96;

fn plain(s: &str, out: &mut Vec<Value>) {
    if !s.is_empty() {
        out.push(json!({"kind":"text","text":s,"source":s}));
    }
}

fn run(s: &[u8]) -> usize {
    s.iter().take_while(|&&x| x == TICK).count()
}

fn inline_part(s: &str, pos: usize) -> Option<(usize, Value)> {
    let before = pos.checked_sub(1).map(|p| s.as_bytes()[p]);
    let tail = &s[pos..];
    if tail.as_bytes()[0] == TICK && before != Some(TICK) {
        let end = 1 + tail[1..].find(['\n', '\x60'])?;
        let inner = &tail[1..end];
        if !inner.is_empty()
            && tail.as_bytes()[end] == TICK
            && tail.as_bytes().get(end + 1) != Some(&TICK)
            && inner.encode_utf16().count() <= 2000
        {
            return Some((
                pos + end + 1,
                json!({"kind":"code","text":inner,"source":&tail[..=end],"language":"","block":false,"closed":true}),
            ));
        }
        return None;
    }
    let (close, limit) = if tail.starts_with("$$") {
        ("$$", 2000)
    } else if before != Some(b'\\') && tail.starts_with("\\[") {
        ("\\]", 2000)
    } else if before != Some(b'\\') && tail.starts_with("\\(") {
        ("\\)", 1000)
    } else {
        return None;
    };
    let mut units = 0;
    for (offset, c) in tail[2..].char_indices() {
        if units > limit {
            break;
        }
        if units > 0 && tail[2 + offset..].starts_with(close) {
            let end = offset + 4;
            return Some((
                pos + end,
                json!({"kind":"math","text":&tail[2..2+offset],"source":&tail[..end],"display":limit==2000}),
            ));
        }
        units += c.len_utf16();
    }
    None
}

fn inline(text: &str, out: &mut Vec<Value>) {
    let mut consumed = 0;
    for (i, b) in text.bytes().enumerate() {
        if i < consumed || !matches!(b, b'\\' | b'$' | TICK) {
            continue;
        }
        if let Some((end, part)) = inline_part(text, i) {
            plain(&text[consumed..i], out);
            out.push(part);
            consumed = end;
        }
    }
    plain(&text[consumed..], out);
}

fn label(s: &str) -> &str {
    let s = s.trim_matches(crate::mentions::space);
    if (1..=30).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_#+.-".contains(&b))
    {
        s
    } else {
        "code"
    }
}

pub fn parse(s: &str) -> Vec<Value> {
    let mut out = vec![];
    let mut start = 0;
    let mut cursor = 0;
    let bytes = s.as_bytes();
    while let Some(off) = s[cursor..].find('\x60') {
        let open = cursor + off;
        let width = run(&bytes[open..]);
        cursor = open + width;
        if width < 3 {
            continue;
        }
        let Some(n) = s[cursor..].find(['\x60', '\n']) else {
            break;
        };
        if bytes[cursor + n] != b'\n' {
            continue;
        }
        let language = label(&s[cursor..cursor + n]);
        let body = cursor + n + 1;
        inline(&s[start..open], &mut out);
        cursor = body;
        let mut close = None;
        while let Some(delta) = s[cursor..].find('\x60') {
            let at = cursor + delta;
            let ticks = run(&bytes[at..]);
            cursor = at + ticks;
            if ticks == width {
                close = Some(at);
                break;
            }
        }
        let raw = &s[body..close.unwrap_or(s.len())];
        if close.is_none() {
            cursor = s.len();
        }
        out.push(json!({"kind":"code","text":raw.strip_suffix('\n').unwrap_or(raw),"source":&s[open..cursor],"language":language,"block":true,"closed":close.is_some()}));
        start = cursor;
    }
    inline(&s[start..], &mut out);
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn repeated_fence_and_math() {
        let s = "price $4 \\(x\\) \x60\x60\x60\x60rs\n\x60\x60\x60\n\x60\x60\x60\x60!";
        let parts = parse(s);
        assert_eq!(parts[1]["display"], false);
        assert_eq!(parts[3]["language"], "rs");
        assert_eq!(parts[3]["text"], "\x60\x60\x60");
        assert_eq!(
            parts
                .iter()
                .map(|p| p["source"].as_str().unwrap())
                .collect::<String>(),
            s
        );
        assert_eq!(
            parse(&format!("\\({}\\)", "😀".repeat(501)))[0]["kind"],
            "text"
        );
    }
}
