//! DOM selection offsets count UTF-16 code units. Byte positions (and even
//! Unicode scalar positions) shift a mention incorrectly after an emoji.
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Span {
    public_key: String,
    start: usize,
    end: usize,
    text: String,
}

#[derive(Debug, Copy, Clone, Deserialize)]
pub struct Range {
    start: usize,
    end: usize,
}

pub fn space(c: char) -> bool {
    (c.is_whitespace() && c != '\u{85}') || c == '\u{feff}'
}

fn whitespace(unit: u16) -> bool {
    char::from_u32(unit.into()).is_some_and(space)
}

fn units(s: &str) -> Vec<u16> {
    s.encode_utf16().collect()
}

fn string(slice: &[u16]) -> crate::Result<String> {
    String::from_utf16(slice).map_err(|_| "selection splits a Unicode character")
}

pub fn query(text: &str, start: usize, end: usize) -> Value {
    let text = units(text);
    if start != end || start > text.len() {
        return Value::Null;
    }
    for i in (start.saturating_sub(81)..start).rev() {
        if text[i] == u16::from(b'@') {
            if i == 0 || whitespace(text[i - 1]) {
                if let Ok(q) = string(&text[i + 1..start]) {
                    return json!({"start": i, "end": start, "query": q});
                }
            }
            break;
        }
        if whitespace(text[i]) {
            break;
        }
    }
    Value::Null
}

impl Span {
    fn valid(&self, content: &[u16]) -> bool {
        let Some(candidate) = content.get(self.start..self.end) else {
            return false;
        };
        candidate.iter().copied().eq(self.text.encode_utf16())
            && (self.start == 0 || whitespace(content[self.start - 1]))
            && content.get(self.end).is_none_or(|&c| {
                whitespace(c) || char::from_u32(c.into()).is_some_and(|ch| ".,!?;:)}]".contains(ch))
            })
    }

    fn shifted(&self, start: usize, end: usize, replacement_end: usize) -> Option<(usize, usize)> {
        if self.end <= start {
            return Some((self.start, self.end));
        }
        if self.start < end {
            return None;
        }
        Some((
            (self.start - end).checked_add(replacement_end)?,
            (self.end - end).checked_add(replacement_end)?,
        ))
    }
}

pub fn update(before: &str, after: &str, spans: Vec<Span>, range: Option<Range>) -> Vec<Span> {
    let old = units(before);
    let new = units(after);
    let known = range.and_then(|Range { start, end }| {
        if start > end || end > old.len() {
            return None;
        }
        let target = new.len().checked_sub(old.len() - end)?;
        (target >= start && old[..start] == new[..start] && old[end..] == new[target..])
            .then_some((start, old.len() - end))
    });
    let (early, late) = if let Some(change) = known {
        (change, change)
    } else if old == new {
        return spans.into_iter().filter(|s| s.valid(&new)).collect();
    } else {
        let shortest = old.len().min(new.len());
        let prefix = old.iter().zip(&new).take_while(|(a, b)| a == b).count();
        let suffix = old
            .iter()
            .rev()
            .zip(new.iter().rev())
            .take_while(|(a, b)| a == b)
            .count();
        (
            (prefix.min(shortest - suffix), suffix),
            (prefix, suffix.min(shortest - prefix)),
        )
    };
    spans
        .into_iter()
        .filter_map(|mut span| {
            // Repeated labels must not let a deletion silently change recipients.
            let shift = |(p, s)| span.shifted(p, old.len() - s, new.len() - s);
            let pos = shift(early)?;
            if Some(pos) != shift(late) {
                return None;
            }
            (span.start, span.end) = pos;
            span.valid(&new).then_some(span)
        })
        .collect()
}

pub fn insert(text: &str, range: Range, address: &str, label: &str) -> crate::Result<Value> {
    let data = units(text);
    let Range { start, end } = range;
    if start > end || end > data.len() {
        return Err("invalid selection");
    }
    let mut content = string(&data[..start])?;
    if start > 0 && !whitespace(data[start - 1]) {
        content.push(' ');
    }
    let label = label
        .split(space)
        .filter(|v| !v.is_empty())
        .collect::<Vec<_>>()
        .join(" ");
    let token = format!("@{label}");
    let start = content.encode_utf16().count();
    let last = start + token.encode_utf16().count();
    content.push_str(&token);
    content.push(' ');
    content.push_str(&string(&data[end..])?);
    Ok(
        json!({"content":content,"span":{"publicKey":address,"start":start,"end":last,"text":token},"caret":last+1}),
    )
}

pub fn serialize(text: &str, mut spans: Vec<Span>) -> crate::Result<Value> {
    let data = units(text);
    let mut cursor = 0;
    let mut content = String::new();
    let mut seen = HashSet::new();
    let mut mentions = Vec::new();
    spans.sort_by_key(|s| s.start);
    for span in spans.iter().filter(|s| s.valid(&data)) {
        if span.start < cursor {
            continue;
        }
        content.push_str(&string(&data[cursor..span.start])?);
        content.push('@');
        content.push_str(&span.public_key);
        if seen.insert(&span.public_key) {
            mentions.push(&span.public_key);
        }
        cursor = span.end;
    }
    content.push_str(&string(&data[cursor..])?);
    Ok(json!({"content":content,"mentions":mentions}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unicode_and_ambiguity() {
        assert_eq!(query("😀 @Bo", 6, 6)["start"], 3);
        assert_eq!(query("a@b", 3, 3), Value::Null);
        let span = |start, id: &str| Span {
            start,
            end: start + 2,
            public_key: id.to_owned(),
            text: "@A".into(),
        };
        let both = vec![span(0, "1"), span(3, "2")];
        assert!(update("@A @A", "@A", both.clone(), None).is_empty());
        assert_eq!(
            update("@A @A", "@A", both, Some(Range { start: 0, end: 3 })),
            vec![span(0, "2")]
        );
        assert_eq!(
            serialize("😀 @A!", vec![span(3, "1")]).unwrap()["content"],
            "😀 @1!"
        );
    }
}
