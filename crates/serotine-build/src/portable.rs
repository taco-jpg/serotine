//! The standalone peer application carries its program, styles, fonts, notices,
//! and Wasm in one file. Refuse assets outside the published output tree.
use super::Result;
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use std::{
    fs,
    path::{Component, Path},
};

fn asset(root: &Path, url: &str) -> Result<String> {
    let file = match url.strip_prefix('/') {
        Some(path) => root.join(path),
        None => root.join("assets").join(url),
    };
    if !file
        .components()
        .all(|c| matches!(c, Component::Normal(_) | Component::CurDir))
        || !file.canonicalize()?.starts_with(root.canonicalize()?)
    {
        return Err("portable asset outside output".into());
    }
    let mime = match file.extension().and_then(|x| x.to_str()) {
        Some("svg") => "image/svg+xml",
        Some("png") => "image/png",
        Some("ttf") => "font/ttf",
        Some("woff") => "font/woff",
        Some("woff2") => "font/woff2",
        _ => return Err(format!("unknown portable asset {url}").into()),
    };
    Ok(format!(
        "data:{mime};base64,{}",
        STANDARD.encode(fs::read(file)?)
    ))
}
pub fn assemble(root: &Path, mut html: String, js: &str, css: &str) -> Result<()> {
    let script = fs::read_to_string(root.join(&js[1..]))?;
    let sheet = fs::read_to_string(root.join(&css[1..]))?;
    let mut styles = String::new();
    let mut start = 0;
    for capture in Regex::new(r#"url\(["']?((?:\./|/)[^"')]+)["']?\)"#)?.captures_iter(&sheet) {
        let m = capture.get(0).ok_or("missing CSS URL")?;
        styles.push_str(&sheet[start..m.start()]);
        styles.push_str(&format!(r#"url("{}")"#, asset(root, &capture[1])?));
        start = m.end();
    }
    styles.push_str(&sheet[start..]);
    let mut licenses = Vec::new();
    for entry in fs::read_dir("public/fonts")? {
        let path = entry?.path();
        if path.extension().is_some_and(|ext| ext == "txt") {
            licenses.push(path)
        }
    }
    licenses.sort();
    let notices = licenses
        .iter()
        .map(fs::read_to_string)
        .collect::<std::io::Result<Vec<_>>>()?
        .join("\n")
        .replace("--", "—");
    html = html.replace("</body>", &format!("<!--\n{notices}\n-->\n</body>"));
    for url in ["/serotine-icon.svg", "/apple-touch-icon.png"] {
        html = html.replace(
            &format!(r#"href="{url}""#),
            &format!(r#"href="{}""#, asset(root, url)?),
        );
    }
    let link = format!(r#"<link rel="stylesheet" href="{css}">"#);
    let module = format!(r#"<script type="module" src="{js}"></script>"#);
    if !html.contains(&link) || !html.contains(&module) {
        return Err("missing portable entry points".into());
    }
    let styles = Regex::new("(?i)</style")?.replace_all(&styles, r"<\/style");
    let script = Regex::new("(?i)</script")?.replace_all(&script, r"<\/script");
    let html = html
        .replacen(&link, &format!("<style>{styles}</style>"), 1)
        .replacen(
            &module,
            &format!(r#"<script type="module">{script}</script>"#),
            1,
        );
    fs::write("dist/Serotine.html", html)?;
    Ok(())
}
