//! Inspect and rebuild bounded profile images before they reach browser codecs.
//! Pixel decoding and thumbnail resampling remain browser operations.
use crate::Result;
const BAD: &str = "This image is malformed or unsupported.";
const ANIM: &str = "Use GIF for animated profile images.";
fn check(ok: bool) -> Result<()> {
    if ok { Ok(()) } else { Err(BAD) }
}
fn size(w: u32, h: u32) -> Result<(u32, u32)> {
    if !(1..=4096).contains(&w) || !(1..=4096).contains(&h) {
        return Err("Images must be at most 4096 × 4096 pixels.");
    }
    Ok((w, h))
}

pub struct Image {
    pub mime: &'static str,
    pub width: u32,
    pub height: u32,
    pub frames: u32,
    pub duration_ms: u32,
    pub bytes: Vec<u8>,
    pub first: Option<Vec<u8>>,
}
impl Image {
    fn still(mime: &'static str, (width, height): (u32, u32), bytes: Vec<u8>) -> Self {
        Self {
            mime,
            width,
            height,
            frames: 1,
            duration_ms: 0,
            bytes,
            first: None,
        }
    }
}

// Lengths from a container are checked against the remaining slice before
// advancing, including on 32-bit WebAssembly builds.
struct Reader<'a>(&'a [u8]);
impl<'a> Reader<'a> {
    fn take(&mut self, n: usize) -> Result<&'a [u8]> {
        let (part, tail) = self.0.split_at_checked(n).ok_or(BAD)?;
        self.0 = tail;
        Ok(part)
    }
    fn byte(&mut self) -> Result<u8> {
        Ok(self.take(1)?[0])
    }
    fn bytes<const N: usize>(&mut self) -> Result<[u8; N]> {
        self.take(N)?.try_into().map_err(|_| BAD)
    }
    fn le16(&mut self) -> Result<u32> {
        Ok(u16::from_le_bytes(self.bytes()?) as u32)
    }
    fn be16(&mut self) -> Result<u32> {
        Ok(u16::from_be_bytes(self.bytes()?) as u32)
    }
    fn le24(&mut self) -> Result<u32> {
        let [a, b, c] = self.bytes()?;
        Ok(u32::from_le_bytes([a, b, c, 0]))
    }
    fn le32(&mut self) -> Result<u32> {
        Ok(u32::from_le_bytes(self.bytes()?))
    }
    fn be32(&mut self) -> Result<u32> {
        Ok(u32::from_be_bytes(self.bytes()?))
    }
    fn blocks(&mut self) -> Result<Vec<u8>> {
        let mut bytes = Vec::new();
        loop {
            let n = self.byte()? as usize;
            if n == 0 {
                return Ok(bytes);
            }
            bytes.extend_from_slice(self.take(n)?);
        }
    }
    fn consumed(&self, source: &'a [u8]) -> &'a [u8] {
        &source[..source.len() - self.0.len()]
    }
}
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = u32::MAX;
    for &byte in bytes {
        crc ^= byte as u32;
        for _ in 0..8 {
            crc = (crc >> 1) ^ if crc & 1 == 1 { 0xedb88320 } else { 0 }
        }
    }
    !crc
}
fn png(mut r: Reader) -> Result<Image> {
    let mut out = r.take(8)?.to_vec();
    let mut dimensions = None;
    let mut pixels = false;
    for i in 0..2048 {
        let full = r.0;
        let length = r.be32()? as usize;
        let signed = r.0;
        let tag = r.take(4)?;
        let data = r.take(length)?;
        let checksum = crc32(r.consumed(signed));
        check(r.be32()? == checksum && tag.iter().all(u8::is_ascii_alphabetic))?;
        check((i == 0) == (tag == b"IHDR"))?;
        match tag {
            b"IHDR" => {
                let mut h = Reader(data);
                let wh = size(h.be32()?, h.be32()?)?;
                let [depth, color, compression, filter, interlace] = h.bytes()?;
                check(h.0.is_empty() && compression == 0 && filter == 0 && interlace <= 1)?;
                check(match color {
                    0 => matches!(depth, 1 | 2 | 4 | 8 | 16),
                    3 => matches!(depth, 1 | 2 | 4 | 8),
                    2 | 4 | 6 => matches!(depth, 8 | 16),
                    _ => false,
                })?;
                dimensions = Some(wh);
            }
            b"acTL" | b"fcTL" | b"fdAT" => return Err(ANIM),
            b"IDAT" => pixels |= !data.is_empty(),
            b"IEND" => check(pixels && data.is_empty() && r.0.is_empty())?,
            b"PLTE" | b"tRNS" => {}
            _ if tag[0].is_ascii_lowercase() => continue,
            _ => return Err(BAD),
        }
        out.extend_from_slice(r.consumed(full));
        if tag == b"IEND" {
            return Ok(Image::still("image/png", dimensions.ok_or(BAD)?, out));
        }
    }
    Err(BAD)
}
fn jpeg(mut r: Reader) -> Result<Image> {
    let mut out = r.take(2)?.to_vec();
    let mut dimensions = None;
    let mut scans = 0;
    while !r.0.is_empty() {
        let start = r.0;
        check(r.byte()? == 0xff)?;
        let mut marker = r.byte()?;
        while marker == 0xff {
            marker = r.byte()?
        }
        if marker == 0xd9 {
            check(scans > 0 && r.0.is_empty())?;
            out.extend_from_slice(start);
            return Ok(Image::still("image/jpeg", dimensions.ok_or(BAD)?, out));
        }
        check(!matches!(marker, 0 | 0xd0..=0xd8))?;
        let n = r.be16()?.checked_sub(2).ok_or(BAD)?;
        let mut data = Reader(r.take(n as usize)?);
        match marker {
            0xc0..=0xc2 => {
                check(dimensions.is_none() && n >= 6 && data.byte()? == 8)?;
                let height = data.be16()?;
                dimensions = Some(size(data.be16()?, height)?);
            }
            0xc3..=0xcf if !matches!(marker, 0xc4 | 0xc8 | 0xcc) => return Err(BAD),
            0xe0..=0xef | 0xfe => continue,
            0xda => {
                scans += 1;
                check(dimensions.is_some() && scans <= 256)?;
                while let Some(&byte) = r.0.first() {
                    if byte != 0xff {
                        r.take(1)?;
                    } else if matches!(r.0.get(1), Some(0 | 0xd0..=0xd7)) {
                        r.take(2)?;
                    } else {
                        break;
                    }
                }
            }
            _ => {}
        }
        out.extend_from_slice(r.consumed(start));
    }
    Err(BAD)
}
fn webp(mut r: Reader) -> Result<Image> {
    let mut out = r.take(12)?.to_vec();
    check(Reader(&out[4..]).le32()? as usize == r.0.len() + 4)?;
    let (mut dimensions, mut canvas, mut alpha) = (None, None, false);
    let initial = r.0.len();
    while !r.0.is_empty() {
        let start = r.0;
        let tag = r.take(4)?;
        let n = r.le32()? as usize;
        let mut data = Reader(r.take(n)?);
        r.take(n % 2)?;
        match tag {
            b"VP8X" => {
                let flags = data.byte()?;
                check(start.len() == initial && n == 10 && flags & 0xc1 == 0 && data.le24()? == 0)?;
                if flags & 2 != 0 {
                    return Err(ANIM);
                }
                canvas = Some(size(data.le24()? + 1, data.le24()? + 1)?);
                let offset = out.len();
                out.extend_from_slice(r.consumed(start));
                out[offset + 8] &= 0x10;
                continue;
            }
            b"VP8 " => {
                check(
                    dimensions.is_none()
                        && data.le24()? & 1 == 0
                        && data.take(3)? == [0x9d, 1, 0x2a],
                )?;
                dimensions = Some(size(data.le16()? & 0x3fff, data.le16()? & 0x3fff)?)
            }
            b"VP8L" => {
                check(dimensions.is_none() && data.byte()? == 0x2f)?;
                let raw = data.le32()?;
                check(raw >> 29 == 0)?;
                dimensions = Some(size(1 + (raw & 0x3fff), 1 + ((raw >> 14) & 0x3fff))?)
            }
            b"ALPH" => {
                check(!alpha && dimensions.is_none() && canvas.is_some() && n > 0)?;
                alpha = true;
            }
            b"ANIM" | b"ANMF" => return Err(ANIM),
            b"EXIF" | b"XMP " | b"ICCP" => continue,
            _ => return Err(BAD),
        }
        out.extend_from_slice(r.consumed(start));
    }
    check(canvas.is_none() || canvas == dimensions)?;
    let len = out.len() as u32 - 8;
    out[4..8].copy_from_slice(&len.to_le_bytes());
    Ok(Image::still("image/webp", dimensions.ok_or(BAD)?, out))
}

// Validate the GIF dictionary without allocating a decoded image. Only the
// expansion length, first index and largest palette index are needed.
#[derive(Clone, Copy, Default)]
struct Word {
    len: u32,
    first: u8,
    max: u8,
}
fn pixels(data: &[u8], minimum: u8, expected: u32, colors: u32) -> Result<()> {
    check((2..=8).contains(&minimum))?;
    let clear = 1usize << minimum;
    let stop = clear + 1;
    let mut dictionary = vec![Word::default(); 4096];
    for (i, w) in dictionary.iter_mut().enumerate().take(clear) {
        *w = Word {
            len: 1,
            first: i as u8,
            max: i as u8,
        }
    }
    let initial = minimum as usize + 1;
    let (mut bits, mut next, mut bit, mut count, mut started) = (initial, stop + 1, 0, 0, false);
    let mut previous: Option<Word> = None;
    while bit + bits <= data.len() * 8 {
        let mut code = 0usize;
        for i in 0..bits {
            code |= (((data[bit / 8] >> (bit % 8)) & 1) as usize) << i;
            bit += 1;
        }
        if code == clear {
            bits = initial;
            next = stop + 1;
            previous = None;
            started = true;
            continue;
        }
        check(started)?;
        if code == stop {
            return check(count == expected);
        }
        let word = if code == next {
            let old = previous.ok_or(BAD)?;
            Word {
                len: old.len + 1,
                ..old
            }
        } else {
            check(code < next && (previous.is_some() || code < clear))?;
            dictionary[code]
        };
        count += word.len;
        check(word.len > 0 && (word.max as u32) < colors && count <= expected)?;
        if let Some(old) = previous
            && next < dictionary.len()
        {
            dictionary[next] = Word {
                len: old.len + 1,
                first: old.first,
                max: old.max.max(word.first),
            };
            next += 1;
            if next == 1 << bits && bits < 12 {
                bits += 1
            }
        }
        previous = Some(word);
    }
    Err(BAD)
}

fn palette(r: &mut Reader, packed: u8, default: u32) -> Result<u32> {
    if packed & 0x80 == 0 {
        return Ok(default);
    }
    let count = 1u32 << ((packed & 7) + 1);
    r.take(3 * count as usize)?;
    Ok(count)
}
fn gif(mut r: Reader) -> Result<Image> {
    let start = r.0;
    r.take(6)?;
    let (w, h) = size(r.le16()?, r.le16()?)?;
    if w > 1024 || h > 512 {
        return Err("GIFs must be at most 1024 × 512 pixels.");
    }
    let flags = r.byte()?;
    r.take(2)?;
    let global = palette(&mut r, flags, 0)?;
    let mut header = r.consumed(start).to_vec();
    header[..6].copy_from_slice(b"GIF89a");
    let mut out = header.clone();
    let mut frames = 0;
    let mut duration_ms = 0;
    let mut loop_seen = false;
    let mut control = None;
    let mut first = None;
    while !r.0.is_empty() {
        let start = r.0;
        match r.byte()? {
            0x3b => {
                check(frames > 0 && control.is_none() && r.0.is_empty())?;
                out.push(0x3b);
                return Ok(Image {
                    mime: "image/gif",
                    width: w,
                    height: h,
                    frames,
                    duration_ms,
                    bytes: out,
                    first,
                });
            }
            0x21 => match r.byte()? {
                0xf9 => {
                    let [len, packed, lo, hi, index, end] = r.bytes()?;
                    check(control.is_none() && len == 4 && end == 0 && packed & 0xf0 == 0)?;
                    control = Some([0x21, 0xf9, len, packed & !2, lo, hi, index, end])
                }
                0xfe => {
                    r.blocks()?;
                }
                0xff => {
                    check(r.byte()? == 11)?;
                    let app = r.take(11)?;
                    let payload = r.blocks()?;
                    if matches!(app, b"NETSCAPE2.0" | b"ANIMEXTS1.0") {
                        check(!loop_seen && frames == 0 && payload.len() == 3 && payload[0] == 1)?;
                        loop_seen = true;
                        out.extend_from_slice(b"\x21\xff\x0bNETSCAPE2.0\x03");
                        out.extend(payload);
                        out.push(0)
                    }
                }
                _ => return Err(BAD),
            },
            0x2c => {
                let (left, top, width, height) = (r.le16()?, r.le16()?, r.le16()?, r.le16()?);
                let flags = r.byte()?;
                check(
                    width > 0
                        && height > 0
                        && left + width <= w
                        && top + height <= h
                        && flags & 0x18 == 0,
                )?;
                frames += 1;
                if frames > 80 || frames * w * h > 32 * 1024 * 1024 {
                    return Err("GIF animation has too many decoded frames or pixels.");
                }
                let colors = palette(&mut r, flags, global)?;
                check(colors > 0)?;
                let delay = if let Some(c) = control {
                    check(c[3] & 1 == 0 || (c[6] as u32) < colors)?;
                    u16::from_le_bytes([c[4], c[5]]) as u32
                } else {
                    0
                };
                duration_ms += if delay < 2 { 100 } else { delay * 10 };
                if duration_ms > 20000 {
                    return Err("GIF animation must be at most 20 seconds per loop.");
                }
                let minimum = r.byte()?;
                pixels(&r.blocks()?, minimum, width * height, colors)?;
                let frame = r.consumed(start);
                if let Some(c) = control.take() {
                    out.extend_from_slice(&c);
                    if first.is_none() {
                        header.extend_from_slice(&c);
                    }
                }
                out.extend_from_slice(frame);
                if first.is_none() {
                    header.extend_from_slice(frame);
                    header.push(0x3b);
                    first = Some(std::mem::take(&mut header));
                }
            }
            _ => return Err(BAD),
        }
    }
    Err(BAD)
}
pub fn inspect(bytes: &[u8]) -> Result<Image> {
    if bytes.is_empty() || bytes.len() > 4 * 1024 * 1024 {
        return Err("Choose an image no larger than 4 MiB.");
    }
    let r = Reader(bytes);
    if bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        png(r)
    } else if bytes.starts_with(&[0xff, 0xd8]) {
        jpeg(r)
    } else if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") {
        webp(r)
    } else if bytes.starts_with(b"GIF87a") || bytes.starts_with(b"GIF89a") {
        gif(r)
    } else {
        Err("Choose a PNG, JPEG, static WebP, or GIF image.")
    }
}

#[cfg(target_arch = "wasm32")]
#[wasm_bindgen::prelude::wasm_bindgen(js_name=profileImage)]
pub fn profile_image(bytes: &[u8]) -> std::result::Result<js_sys::Object, wasm_bindgen::JsValue> {
    use js_sys::{Reflect, Uint8Array};
    let image = inspect(bytes).map_err(js_sys::Error::new)?;
    let answer = crate::envelope::dict(&[
        ("mime", image.mime.into()),
        ("width", image.width.into()),
        ("height", image.height.into()),
        ("frames", image.frames.into()),
        ("durationMs", image.duration_ms.into()),
        ("bytes", Uint8Array::from(image.bytes.as_slice()).into()),
    ])?;
    if let Some(frame) = image.first {
        Reflect::set(
            &answer,
            &"firstFrame".into(),
            &Uint8Array::from(frame.as_slice()),
        )?;
    }
    Ok(answer)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn complete_frame_required() {
        let bytes =
            hex::decode("47494638396101000100800000000000ffffff2c00000000010001000002024401003b")
                .unwrap();
        let parsed = inspect(&bytes).unwrap();
        assert_eq!(parsed.first.as_ref(), Some(&bytes));
        assert_eq!(parsed.duration_ms, 100);
        for len in 0..bytes.len() {
            assert!(inspect(&bytes[..len]).is_err())
        }
    }
    #[test]
    fn length_checks_before_allocation() {
        for bytes in [
            b"RIFF\xff\xff\xff\xffWEBP".as_slice(),
            b"\x89PNG\r\n\x1a\n\xff\xff\xff\xffIHDR",
            b"\xff\xd8\xff\xe1\xff\xff",
        ] {
            assert!(inspect(bytes).is_err())
        }
    }
}
