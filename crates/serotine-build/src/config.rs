//! The browser and installed renderer must compile the same set of public
//! observer pins. Only pass checked public values to the bundler's define map.
use super::{Result, node, preview};
use serde_json::{Value, json};
use std::{collections::HashSet, env, process::Command};

pub(super) fn migration() -> bool {
    env::var("SEROTINE_V5_MIGRATION").as_deref() == Ok("1")
}

const MARKER: &str = "dist/client-migration-pins";
struct Settings {
    defines: Value,
    pins: String,
    count: usize,
}

fn settings(enabled: bool, migrate: bool, raw: &str) -> Result<Settings> {
    let enabled = enabled || migrate;
    let pins: Vec<_> = if !enabled || raw.is_empty() {
        vec![]
    } else {
        raw.split(',').map(str::trim).collect()
    };
    if !pins.is_empty()
        && (!(2..=8).contains(&pins.len())
            || pins.iter().copied().collect::<HashSet<_>>().len() != pins.len()
            || pins.iter().any(|key| {
                key.len() != 130
                    || !key.starts_with("04")
                    || !key
                        .bytes()
                        .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
            }))
    {
        return Err("Supply two to eight distinct P-256 witness public keys.".into());
    }
    if migrate {
        if pins.is_empty() {
            return Err("V5 migration requires independent witness public keys.".into());
        }
        for key in &pins {
            p256::PublicKey::from_sec1_bytes(&hex::decode(key)?)
                .map_err(|_| "Invalid migration witness public key.")?;
        }
    }
    Ok(Settings {
        count: pins.len(),
        defines: json!({
            "__SEROTINE_V5_WITNESS_KEYS__":serde_json::to_string(&pins)?,
            "__SEROTINE_V5_PREVIEW__":enabled.to_string(),
            "__SEROTINE_V5_MIGRATION__":migrate.to_string()
        }),
        pins: if migrate {
            pins.join(",")
        } else {
            String::new()
        },
    })
}

fn selected() -> Result<Settings> {
    settings(
        preview(),
        migration(),
        &env::var("SEROTINE_V5_WITNESS_KEYS").unwrap_or_default(),
    )
}

/// Show the chosen mode without echoing operator keys or reaching a service.
pub(super) fn mode() -> Result<()> {
    let config = selected()?;
    println!(
        "{}",
        json!({"preview":preview(),"migration":migration(),"witnesses":config.count})
    );
    Ok(())
}

pub(super) fn bundler() -> Result<Command> {
    let mut cmd = node();
    cmd.env("SEROTINE_CLIENT_DEFINES", selected()?.defines.to_string())
        .env_remove("SEROTINE_V5_WITNESS_KEYS");
    Ok(cmd)
}

pub(super) fn record_browser() -> Result<()> {
    std::fs::write(MARKER, selected()?.pins)?;
    Ok(())
}

fn same_pins(expected: String, browser: &str) -> Result<String> {
    if expected != browser {
        return Err(
            "Rebuild the browser and Worker together with the same migration settings.".into(),
        );
    }
    Ok(expected)
}
pub(super) fn worker_pins() -> Result<String> {
    let browser = match std::fs::read_to_string(MARKER) {
        Ok(v) => v,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    same_pins(selected()?.pins, &browser)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn definitions(enabled: bool, raw: &str) -> Result<Value> {
        Ok(settings(enabled, false, raw)?.defines)
    }
    #[test]
    fn migration_binds_the_same_ordered_public_points() {
        use p256::elliptic_curve::sec1::ToEncodedPoint;
        let point = |scalar: u8| {
            let secret = p256::SecretKey::from_slice(&[scalar; 32]).unwrap();
            hex::encode(secret.public_key().to_encoded_point(false).as_bytes())
        };
        let (a, b) = (point(1), point(2));
        let raw = format!("{a},{b}");
        let config = settings(false, true, &raw).unwrap();
        assert_eq!(config.defines["__SEROTINE_V5_PREVIEW__"], "true");
        assert_eq!(config.defines["__SEROTINE_V5_MIGRATION__"], "true");
        assert_eq!(same_pins(config.pins.clone(), &raw).unwrap(), raw);
        assert!(same_pins(config.pins, &format!("{b},{a}")).is_err());
        assert!(same_pins(String::new(), &raw).is_err());
        assert!(settings(false, true, "").is_err());
        assert!(settings(false, true, &format!("{a},04{}", "0".repeat(128))).is_err());
        assert_eq!(settings(true, false, &raw).unwrap().pins, "");
    }
    #[test]
    fn pins_are_public_distinct_and_only_enabled_in_preview() {
        let a = format!("04{}", "a".repeat(128));
        let b = format!("04{}", "b".repeat(128));
        let joined = format!(" {a}, {b} ");
        assert_eq!(
            definitions(false, &joined).unwrap()["__SEROTINE_V5_WITNESS_KEYS__"],
            "[]"
        );
        assert_eq!(
            definitions(true, &joined).unwrap()["__SEROTINE_V5_WITNESS_KEYS__"],
            json!([a, b]).to_string()
        );
        for raw in [
            a.clone(),
            format!("{a},{a}"),
            format!("{a},secret"),
            format!("{a},{}", b.to_uppercase()),
            format!("{a},{b},"),
        ] {
            assert!(definitions(true, &raw).is_err());
        }
        let values: Vec<_> = (0..9).map(|i| format!("04{i:0128x}")).collect();
        assert!(definitions(true, &values[..8].join(",")).is_ok());
        assert!(definitions(true, &values.join(",")).is_err());
    }
}
