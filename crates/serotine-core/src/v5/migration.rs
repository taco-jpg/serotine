//! Migration uses the current account keys, never a relay-created installation.
//! Only a configured witness can pull work. Empty rosters can be witnessed
//! after a signed preparation request, before the first permanent device add.
use super::*;

// During the first release only the two reviewed accounts may enroll.
// For those accounts the v4 fence must precede even the inbox drain.
pub(super) fn selected(config: &crate::Config, address: &str) -> Result<bool> {
    let Some(hashes) = config.v5_canary_hashes.as_deref() else {
        return Ok(config.v5_migration);
    };
    let invalid_config = || Error::unavailable("Invalid v5 canary configuration.");
    let (a, b) = hashes.split_once(',').ok_or_else(invalid_config)?;
    if !config.v5_migration || a == b || !protocol::hash(a) || !protocol::hash(b) {
        return Err(invalid_config());
    }
    let digest = hex::encode(Sha256::digest(address.as_bytes()));
    Ok(digest == a || digest == b)
}

pub(super) fn trusted<'a>(ctx: &'a Context<'_>) -> Result<Vec<&'a str>> {
    let keys: Vec<_> = ctx
        .config
        .v5_witness_keys
        .as_deref()
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .collect();
    if !(2..=8).contains(&keys.len())
        || keys.iter().enumerate().any(|(i, k)| {
            !protocol::public_key(k)
                || keys[..i].contains(k)
                || !hex::decode(k)
                    .is_ok_and(|bytes| p256::PublicKey::from_sec1_bytes(&bytes).is_ok())
        })
    {
        return Err(Error::unavailable(
            "Missing or invalid migration witness configuration.",
        ));
    }
    Ok(keys)
}

pub(super) async fn watch(ctx: &Context<'_>, owner: &str) -> Result<()> {
    execute(
        ctx.db,
        "INSERT INTO V5Watch(owner,expires) VALUES (?1,?2)
        ON CONFLICT(owner) DO UPDATE SET expires=excluded.expires WHERE expires < ?3",
        vec![
            json!(owner),
            json!(ctx.now + 180_000),
            json!(ctx.now + 90_000),
        ],
    )
    .await?;
    Ok(())
}

pub(super) async fn prepare(
    ctx: &Context<'_>,
    owner: &str,
    keys: &[&str],
    d: &Value,
) -> Result<Value> {
    if !exact(d, &["witnesses"], &[]) || d["witnesses"] != json!(keys) || keys.contains(&owner) {
        return Err(Error::new(
            409,
            "Different migration settings on this device and the relay. Reload before upgrading.",
        ));
    }
    if first(
        ctx.db,
        "SELECT 1 FROM PeerEncryptionKey WHERE address=?",
        vec![json!(owner)],
    )
    .await?
    .is_none()
    {
        return Err(invalid());
    }
    watch(ctx, owner).await?;
    Ok(json!({"success":true}))
}

pub(super) async fn work(
    ctx: &Context<'_>,
    signer: &str,
    keys: &[&str],
    d: &Value,
) -> Result<Value> {
    if !keys.contains(&signer) {
        return Err(Error::new(
            403,
            "Only configured witnesses can read the work queue.",
        ));
    }
    let after = s(d, "after");
    if !exact(d, &["after"], &[]) || !(d["after"] == "" || protocol::public_key(after)) {
        return Err(invalid());
    }
    execute(
        ctx.db,
        "DELETE FROM V5Watch WHERE owner IN
        (SELECT owner FROM V5Watch WHERE expires<=? ORDER BY expires LIMIT 64)",
        vec![json!(ctx.now)],
    )
    .await?;
    let items = rows(
        ctx.db,
        "SELECT q.owner FROM V5Watch q
        WHERE q.expires>?1 AND q.owner>?2
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity r WHERE r.publicKey=q.owner)
        AND NOT EXISTS (SELECT 1 FROM V5Witness w WHERE w.owner=q.owner AND w.signer=?3
            AND w.observed>?4 AND w.head=COALESCE(
                (SELECT head FROM V5Change WHERE owner=q.owner ORDER BY revision DESC LIMIT 1),?5))
        ORDER BY q.owner LIMIT 16",
        vec![
            json!(ctx.now),
            json!(after),
            json!(signer),
            json!(ctx.now - 25_000),
            json!(EMPTY),
        ],
    )
    .await?;
    Ok(
        json!({"success":true,"addresses":items.iter().map(|item| &item["owner"]).collect::<Vec<_>>()}),
    )
}

pub(super) async fn require_observed(
    ctx: &Context<'_>,
    owner: &str,
    prior: &str,
    next: &str,
) -> Result<()> {
    // A lost response to an identical add must remain idempotent.
    if first(
        ctx.db,
        "SELECT 1 FROM V5Change WHERE owner=? AND head=?",
        vec![json!(owner), json!(next)],
    )
    .await?
    .is_some()
    {
        return Ok(());
    }
    let pins = trusted(ctx)?;
    let signatures = rows(
        ctx.db,
        "SELECT signer FROM V5Witness WHERE owner=? AND head=? AND observed>? AND observed<=?",
        vec![
            json!(owner),
            json!(prior),
            json!(ctx.now - protocol::AUTH_WINDOW_MS),
            json!(ctx.now + protocol::AUTH_WINDOW_MS),
        ],
    )
    .await?;
    // (owner, signer) is unique. Each receipt was verified by authorize().
    if signatures
        .iter()
        .filter(|row| pins.contains(&s(row, "signer")))
        .count()
        <= pins.len() / 2
    {
        return Err(Error::new(
            409,
            "Waiting for witnesses before adding this device.",
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn staged_release_limits_enrollment_and_fences_selected_addresses() {
        let mut config = crate::Config::default();
        let alice = "04".to_owned() + &"a".repeat(128);
        let bob = "04".to_owned() + &"b".repeat(128);
        let other = "04".to_owned() + &"c".repeat(128);
        assert!(!selected(&config, &alice).unwrap());
        let a = hex::encode(Sha256::digest(alice.as_bytes()));
        let b = hex::encode(Sha256::digest(bob.as_bytes()));
        config.v5_canary_hashes = Some(format!("{a},{b}"));
        assert!(selected(&config, &other).is_err());
        config.v5_migration = true;
        assert!(selected(&config, &alice).unwrap());
        assert!(selected(&config, &bob).unwrap());
        assert!(!selected(&config, &other).unwrap());
        for bad in [format!("{a},{a}"), format!("{a},bad"), format!("{a},{b},")] {
            config.v5_canary_hashes = Some(bad);
            assert!(selected(&config, &other).is_err());
        }
        config.v5_canary_hashes = None;
        assert!(selected(&config, &other).unwrap());
    }
}
