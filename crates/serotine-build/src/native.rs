//! Installed renderer packaging. Only the bundler plugins require Node.
use super::{Result, client, forbidden, output, preview, public_assets, web_path};
use regex::Regex;
use serde_json::{Value, json};
use std::{env, fs, path::Path};
use url::Url;

const ROOT: &str = "native/web/dist";
const TEMPLATE: &str = include_str!("../../../native/web/index.html");
const BAD_ORIGIN: &str = "SEROTINE_RELAY_ORIGIN must be a public HTTPS hostname on port 443, with no path, credentials, query or fragment.";

fn origin(raw: &str, development: bool) -> Result<String> {
    let url = Url::parse(raw).map_err(|_| BAD_ORIGIN)?;
    let host = url.domain().ok_or(BAD_ORIGIN)?;
    let labels: Vec<_> = host.split('.').collect();
    let last = labels.last().copied().ok_or(BAD_ORIGIN)?;
    let valid_label = |label: &&str| {
        (1..=63).contains(&label.len())
            && !label.starts_with('-')
            && !label.ends_with('-')
            && label
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || c == b'-')
    };
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.path() != "/"
        || url.query().is_some()
        || url.fragment().is_some()
        || labels.len() < 2
        || !labels.iter().all(valid_label)
        || last.len() < 2
        || !last.bytes().all(|c| c.is_ascii_alphabetic())
        || matches!(
            last,
            "localhost" | "local" | "internal" | "lan" | "home" | "onion"
        )
    {
        return Err(BAD_ORIGIN.into());
    }
    if !development
        && (matches!(last, "invalid" | "test" | "example")
            || (labels[labels.len() - 2] == "example" && matches!(last, "com" | "net" | "org")))
    {
        return Err(
            "A release requires a deployed relay outside the reserved example and test domains."
                .into(),
        );
    }
    Ok(url.origin().ascii_serialization())
}

fn config(
    development: bool,
    relay: &str,
    version: &str,
    preview: bool,
    witnesses: &str,
) -> Result<Value> {
    if preview && (!development || witnesses.trim().is_empty()) {
        return Err(
            "The v5 installed preview requires a development build and pinned witnesses.".into(),
        );
    }
    if !Regex::new(r"^[0-9]+\.[0-9]+\.[0-9]+$")?.is_match(version) {
        return Err("SEROTINE_APP_VERSION must have the form major.minor.patch.".into());
    }
    let mut value = json!({"relayOrigin":origin(relay,development)?,"version":version,"development":development});
    if preview {
        value["v5Preview"] = json!(true)
    }
    Ok(value)
}
fn package(root: &Path, manifest: &Value, settings: &Value) -> Result<()> {
    let inputs = manifest["inputs"]
        .as_array()
        .filter(|i| !i.is_empty())
        .ok_or("missing installed bundle inputs")?;
    for value in inputs {
        let path = value
            .as_str()
            .ok_or("invalid bundle input")?
            .replace('\\', "/");
        if forbidden(&path)
            || ["app/api/", "app/actions", "@opennextjs", "node:"]
                .iter()
                .any(|s| path.contains(s))
        {
            return Err(format!("installed renderer includes a server dependency {path}").into());
        }
    }
    let recovery = if settings["v5Preview"] == true {
        let entry = manifest["recovery"]
            .as_str()
            .ok_or("missing installed v5 worker")?;
        let name = web_path(root, entry)?;
        if !Regex::new(r"^/assets/recovery-[A-Z0-9]+\.js$")?.is_match(&name)
            || !Path::new(entry).is_file()
        {
            return Err("unexpected installed v5 worker".into());
        }
        format!(r#"<meta name="serotine-v5-recovery" content="{name}">"#)
    } else {
        if !manifest["recovery"].is_null() {
            return Err("unexpected preview worker in main build".into());
        }
        String::new()
    };
    for asset in ["app.js", "theme.css"] {
        if fs::metadata(root.join(asset))?.len() == 0 {
            return Err(format!("empty installed asset {asset}").into());
        }
    }
    let css = if root.join("app.css").is_file() {
        r#"<link rel="stylesheet" href="/app.css">"#
    } else {
        ""
    };
    fs::write(
        root.join("native-config.json"),
        format!("{}\n", serde_json::to_string_pretty(settings)?),
    )?;
    fs::write(
        root.join("bundle-inputs.json"),
        serde_json::to_vec_pretty(inputs)?,
    )?;
    fs::write(
        root.join("index.html"),
        TEMPLATE
            .replace("<!-- recovery -->", &recovery)
            .replace("<!-- app-css -->", css),
    )?;
    Ok(())
}
pub(super) fn build(development: bool) -> Result<()> {
    let root = Path::new(ROOT);
    let relay = env::var("SEROTINE_RELAY_ORIGIN").map_err(
        |_| "Set SEROTINE_RELAY_ORIGIN to the HTTPS origin of your Serotine relay before building.",
    )?;
    let package_json: Value = serde_json::from_slice(&fs::read("package.json")?)?;
    let version = env::var("SEROTINE_APP_VERSION")
        .ok()
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| {
            package_json["version"]
                .as_str()
                .unwrap_or_default()
                .to_owned()
        });
    let settings = config(
        development,
        &relay,
        &version,
        preview(),
        &env::var("SEROTINE_V5_WITNESS_KEYS").unwrap_or_default(),
    )?;
    client()?;
    if root.try_exists()? {
        fs::remove_dir_all(root)?;
    }
    let build = || -> Result<()> {
        public_assets(Path::new("public"), root)?;
        let sw = root.join("messaging-sw.js");
        if sw.try_exists()? {
            fs::remove_file(sw)?;
        }
        let manifest =
            output(super::config::bundler()?.args(["scripts/native-build.mjs", "--bundle"]))?;
        package(root, &manifest, &settings)
    };
    if let Err(error) = build() {
        if root.try_exists()? {
            fs::remove_dir_all(root)?;
        }
        return Err(error);
    }
    eprintln!(
        "Bundled Serotine {version} ({}) for {}",
        if development {
            "development"
        } else {
            "release"
        },
        settings["relayOrigin"].as_str().unwrap_or_default()
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn origin_requires_public_https() {
        assert_eq!(
            origin("https://relay.serotine.org:443", true).unwrap(),
            "https://relay.serotine.org"
        );
        assert_eq!(
            origin("https://native-development.invalid", true).unwrap(),
            "https://native-development.invalid"
        );
        for value in [
            "http://relay.serotine.org",
            "https://relay.serotine.org:8443",
            "https://localhost",
            "https://dev.localhost",
            "https://dev.local",
            "https://internal",
            "https://server.internal",
            "https://127.0.0.1",
            "https://[::1]",
            "https://user:pass@relay.serotine.org",
            "https://relay.serotine.org/path",
            "https://relay.serotine.org?q=x",
            "https://relay.serotine.org#x",
            "https://-invalid.example",
            "https://relay..example",
            "https://svc.home",
            "https://svc.lan",
            "https://svc.onion",
        ] {
            assert!(origin(value, true).is_err(), "{value}")
        }
    }
    #[test]
    fn release_policy() {
        for value in [
            "https://native-development.invalid",
            "https://relay.example.com",
            "https://relay.test",
            "https://relay.example",
            "https://new.example.org",
            "https://example.net",
        ] {
            assert!(origin(value, false).is_err(), "{value}")
        }
        let relay = "https://relay.serotine.org";
        assert_eq!(origin(relay, false).unwrap(), relay);
        assert!(config(false, relay, "1.2.3", true, "pin").is_err());
        assert!(config(true, relay, "1.2.3", true, "").is_err());
        assert!(config(true, relay, "1.2", false, "").is_err());
        assert_eq!(
            config(false, relay, "1.2.3", false, "").unwrap(),
            json!({"relayOrigin":relay,"version":"1.2.3","development":false})
        );
    }
}
