//! The browser and installed renderer must compile the same set of public
//! observer pins. Only pass checked public values to the bundler's define map.
use super::{Result, node, preview};
use serde_json::{Value, json};
use std::{collections::HashSet, env, process::Command};

fn definitions(enabled: bool, raw: &str) -> Result<Value> {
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
    Ok(
        json!({"__SEROTINE_V5_WITNESS_KEYS__":serde_json::to_string(&pins)?,"__SEROTINE_V5_PREVIEW__":enabled.to_string()}),
    )
}

pub(super) fn bundler() -> Result<Command> {
    let options = definitions(
        preview(),
        &env::var("SEROTINE_V5_WITNESS_KEYS").unwrap_or_default(),
    )?;
    let mut cmd = node();
    cmd.env("SEROTINE_CLIENT_DEFINES", options.to_string())
        .env_remove("SEROTINE_V5_WITNESS_KEYS");
    Ok(cmd)
}

#[cfg(test)]
mod tests {
    use super::*;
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
