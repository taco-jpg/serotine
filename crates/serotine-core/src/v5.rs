//! Opt-in device directory and one-use keys. Both adapters use the same SQL.
//! Clients, witnesses and the relay each verify both directory signatures.
use crate::{
    Context, Error, Result, auth,
    protocol::{self, RequestProof, exact, n, s},
    storage::{Query, execute, first, rows},
};
use ml_dsa::{EncodedVerifyingKey, MlDsa87, Signature, Verifier, VerifyingKey};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

const EMPTY: &str = "0000000000000000000000000000000000000000000000000000000000000000";
mod migration;
const ACTIVE: &str = "EXISTS (SELECT 1 FROM V5Change WHERE owner=? AND device=? AND op='add')
 AND NOT EXISTS (SELECT 1 FROM V5Change WHERE owner=? AND device=? AND op='revoke')";
fn invalid() -> Error {
    Error::bad("Invalid v5 request.")
}
fn conflict() -> Error {
    Error::new(
        409,
        "Device state changed. Recheck the v5 directory and local device.",
    )
}
fn digest(bytes: impl AsRef<[u8]>) -> String {
    hex::encode(Sha256::digest(bytes))
}
async fn verification_key(ctx: &Context<'_>, owner: &str) -> Result<VerifyingKey<MlDsa87>> {
    let record = first(
        ctx.db,
        "SELECT verification FROM PeerEncryptionKey WHERE address=?",
        vec![json!(owner)],
    )
    .await?
    .ok_or_else(invalid)?;
    let raw = protocol::decode_base64(s(&record, "verification"), 2592).ok_or_else(invalid)?;
    let encoded =
        EncodedVerifyingKey::<MlDsa87>::try_from(raw.as_slice()).map_err(|_| invalid())?;
    Ok(VerifyingKey::decode(&encoded))
}
fn signed(verifier: &VerifyingKey<MlDsa87>, data: &Value, owner: &str, fields: Value) -> bool {
    let text = protocol::js_json(&fields);
    protocol::verify_signature(&text, s(data, "signature"), owner)
        && protocol::decode_base64(s(data, "pqSignature"), 4627)
            .and_then(|raw| Signature::<MlDsa87>::try_from(raw.as_slice()).ok())
            .is_some_and(|signature| verifier.verify(text.as_bytes(), &signature).is_ok())
}
fn binding(owner: &str, device: &str) -> Vec<Value> {
    vec![json!(owner), json!(device), json!(owner), json!(device)]
}
async fn active(ctx: &Context<'_>, owner: &str, device: &str) -> Result<()> {
    if !protocol::hash(device)
        || first(
            ctx.db,
            &format!("SELECT 1 WHERE {ACTIVE}"),
            binding(owner, device),
        )
        .await?
        .is_none()
    {
        return Err(conflict());
    }
    Ok(())
}
async fn change(ctx: &Context<'_>, owner: &str, d: &Value) -> Result<Value> {
    let (op, device, identity, previous, rev) = (
        s(d, "op"),
        s(d, "device"),
        s(d, "identity"),
        s(d, "previous"),
        n(d, "revision"),
    );
    if !exact(
        d,
        &[
            "op",
            "device",
            "identity",
            "previous",
            "revision",
            "signature",
            "pqSignature",
        ],
        &[],
    ) || !matches!(op, "add" | "revoke")
        || !protocol::hash(previous)
        || !(1..=64).contains(&rev)
        || digest(protocol::decode_base64(identity, 33).ok_or_else(invalid)?) != device
    {
        return Err(invalid());
    }
    let fields = json!([
        "Serotine-V5-Directory",
        owner,
        rev,
        previous,
        op,
        device,
        identity
    ]);
    if !signed(
        &verification_key(ctx, owner).await?,
        d,
        owner,
        fields.clone(),
    ) {
        return Err(invalid());
    }
    let head = digest(protocol::js_json(&fields));
    if ctx.config.v5_migration && op == "add" {
        migration::require_observed(ctx, owner, previous, &head).await?;
    }
    let edits=execute(ctx.db,"INSERT OR IGNORE INTO V5Change(owner,revision,head,device,op,entry)
        SELECT ?1,?2,?3,?4,?5,?6 WHERE EXISTS (SELECT 1 FROM PeerEncryptionKey WHERE address=?1)
        AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey=?1)
        AND ?2=COALESCE((SELECT MAX(revision) FROM V5Change WHERE owner=?1),0)+1
        AND ?7=COALESCE((SELECT head FROM V5Change WHERE owner=?1 ORDER BY revision DESC LIMIT 1),?8)
        AND ((?5='add' AND (SELECT COALESCE(SUM(CASE op WHEN 'add' THEN 1 ELSE -1 END),0) FROM V5Change WHERE owner=?1)<4)
        OR (?5='revoke' AND EXISTS (SELECT 1 FROM V5Change WHERE owner=?1 AND device=?4 AND op='add')))",
        vec![json!(owner),json!(rev),json!(head),json!(device),json!(op),json!(d.to_string()),json!(previous),json!(EMPTY)]).await?;
    if edits != 1
        && first(
            ctx.db,
            "SELECT 1 FROM V5Change WHERE owner=? AND revision=? AND head=?",
            vec![json!(owner), json!(rev), json!(head)],
        )
        .await?
        .is_none()
    {
        return Err(conflict());
    }
    Ok(json!({"success":true,"head":head}))
}
async fn publish(ctx: &Context<'_>, owner: &str, device: &str, d: &Value) -> Result<Value> {
    let keys = d["keys"]
        .as_array()
        .filter(|v| !v.is_empty() && v.len() <= 6)
        .ok_or_else(invalid)?;
    if !exact(d, &["device", "keys"], &[]) {
        return Err(invalid());
    }
    let verifier = verification_key(ctx, owner).await?;
    let mut batch = vec![Query::new(
        "DELETE FROM V5Prekey WHERE expires<=?",
        vec![json!(ctx.now)],
    )];
    for key in keys {
        let (id, expires, bundle) = (n(key, "id"), n(key, "expires"), s(key, "bundle"));
        if !exact(
            key,
            &["id", "expires", "bundle", "signature", "pqSignature"],
            &[],
        ) || !(1..=u32::MAX as i64).contains(&id)
            || expires <= ctx.now
            || expires > ctx.now + 7 * 86_400_000 + 60_000
            || protocol::decode_base64(bundle, 1763).is_none()
            || !signed(
                &verifier,
                key,
                owner,
                json!(["Serotine-V5-Prekey", owner, device, id, expires, bundle]),
            )
        {
            return Err(invalid());
        }
        batch.push(Query::new("INSERT OR IGNORE INTO V5Prekey(owner,device,id,expires,entry)
            SELECT ?1,?2,?3,?4,?5 WHERE (SELECT COUNT(*) FROM V5Prekey WHERE owner=?1 AND device=?2)<128
            AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey=?1)
            AND NOT EXISTS (SELECT 1 FROM V5Change WHERE owner=?1 AND device=?2 AND op='revoke')",
            vec![json!(owner),json!(device),json!(id),json!(expires),json!(key.to_string())]));
    }
    let writes = ctx.db.batch(batch).await?;
    if writes.len() != keys.len() + 1 {
        return Err(conflict());
    }
    // A retry can arrive after a claim. It must leave the old claimed flag
    // intact. A full queue or different entry under the same id is a conflict.
    for (key, result) in keys.iter().zip(writes.iter().skip(1)) {
        if result.changes == 1 {
            continue;
        }
        let prior = first(
            ctx.db,
            "SELECT entry FROM V5Prekey WHERE owner=? AND device=? AND id=?",
            vec![json!(owner), json!(device), key["id"].clone()],
        )
        .await?;
        let saved = prior.and_then(|row| serde_json::from_str::<Value>(s(&row, "entry")).ok());
        if saved.as_ref() != Some(key) {
            return Err(conflict());
        }
    }
    Ok(json!({"success":true}))
}
pub async fn handle(
    ctx: &Context<'_>,
    action: &str,
    d: &Value,
    proof: &RequestProof,
) -> Result<Value> {
    if !ctx.config.v5_preview && !ctx.config.v5_migration {
        return Err(Error::new(403, "V5 preview disabled."));
    }
    let rate = match action {
        "v5:prepare" if ctx.config.v5_migration => 20,
        "v5:work" if ctx.config.v5_migration => 120,
        "v5:directory" | "v5:status" | "v5:anchor" => 10_000,
        "v5:attest" => 500,
        "v5:change" => 12,
        "v5:publish" => 30,
        "v5:claim" => 100,
        _ => return Err(invalid()),
    };
    auth::authorize(ctx, action, d, proof).await?;
    auth::limit_writes(ctx, proof, action, rate).await?;
    let owner = proof.public_key.as_str();
    let device = s(d, "device");
    if matches!(action, "v5:prepare" | "v5:change")
        && ctx.config.v5_canary_hashes.is_some()
        && !migration::selected(ctx.config, owner)?
    {
        return Err(Error::new(403, "This account is outside the v5 rollout."));
    }
    if ctx.config.v5_migration {
        let keys = migration::trusted(ctx)?;
        match action {
            "v5:prepare" => return migration::prepare(ctx, owner, &keys, d).await,
            "v5:work" => return migration::work(ctx, owner, &keys, d).await,
            _ => {}
        }
    }
    if action == "v5:attest" {
        let peer = s(d, "address");
        if !ctx
            .config
            .v5_witness_keys
            .as_deref()
            .unwrap_or_default()
            .split(',')
            .any(|k| k.trim() == owner)
            || !exact(d, &["address", "revision", "head", "binding"], &[])
            || !protocol::public_key(peer)
            || !protocol::hash(s(d, "head"))
            || !protocol::lower_hex(s(d, "binding"), 128)
            || !protocol::integer(&d["revision"]).is_some_and(|revision| {
                (1..=64).contains(&revision)
                    || (ctx.config.v5_migration && revision == 0 && s(d, "head") == EMPTY)
            })
        {
            return Err(invalid());
        }
        let writes=execute(ctx.db,"INSERT INTO V5Witness(owner,signer,head,observed,proof)
          SELECT ?1,?2,?3,?4,?5 WHERE ?3=COALESCE((SELECT head FROM V5Change WHERE owner=?1 ORDER BY revision DESC LIMIT 1),?7)
          AND ?6=COALESCE((SELECT MAX(revision) FROM V5Change WHERE owner=?1),0)
          AND (?6>0 OR EXISTS(SELECT 1 FROM V5Watch WHERE owner=?1 AND expires>?8))
          AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey=?1)
          ON CONFLICT(owner,signer) DO UPDATE SET head=excluded.head, observed=excluded.observed, proof=excluded.proof
          WHERE excluded.observed>observed",
          vec![json!(peer),json!(owner), d["head"].clone(), json!(proof.timestamp),json!(json!(proof).to_string()), d["revision"].clone(),json!(EMPTY),json!(ctx.now)]).await?;
        if writes != 1 {
            return Err(conflict());
        }
        return Ok(json!({"success":true}));
    }
    if action == "v5:directory" {
        let peer = s(d, "address");
        if !exact(d, &["address"], &[]) || !protocol::public_key(peer) {
            return Err(invalid());
        }
        auth::require_active(ctx, peer, true).await?;
        let entries = rows(
            ctx.db,
            "SELECT entry FROM V5Change WHERE owner=? ORDER BY revision LIMIT 64",
            vec![json!(peer)],
        )
        .await?;
        if ctx.config.v5_migration
            && !entries.is_empty()
            && !migration::trusted(ctx)?.contains(&owner)
        {
            migration::watch(ctx, peer).await?;
        }
        let witnesses = rows(ctx.db, "SELECT proof FROM V5Witness WHERE owner=? AND observed>? ORDER BY observed DESC LIMIT 8", vec![json!(peer),json!(ctx.now-protocol::AUTH_WINDOW_MS)]).await?;
        return Ok(
            json!({"success":true,"changes":entries.iter().map(|r|&r["entry"]).collect::<Vec<_>>(),
            "witnesses":witnesses.iter().map(|r|&r["proof"]).collect::<Vec<_>>() }),
        );
    }
    if action == "v5:change" {
        return change(ctx, owner, d).await;
    }
    active(ctx, owner, device).await?;
    match action {
        "v5:publish" => publish(ctx, owner, device, d).await,
        "v5:status" if exact(d, &["device"], &[]) => {
            let row=first(ctx.db,"SELECT COUNT(*) AS available, COALESCE((SELECT token FROM V5Anchor WHERE owner=?1 AND device=?2),?3) AS token FROM V5Prekey WHERE owner=?1 AND device=?2 AND claimed=0 AND expires>?",vec![json!(owner),json!(device),json!(EMPTY),json!(ctx.now+60_000)]).await?.ok_or_else(conflict)?;
            Ok(json!({"success":true,"available":row["available"],"token":row["token"]}))
        }
        "v5:anchor"
            if exact(d, &["device", "previous", "token"], &[])
                && protocol::hash(s(d, "previous"))
                && protocol::hash(s(d, "token"))
                && s(d, "token") != EMPTY =>
        {
            let touched=execute(ctx.db,"INSERT INTO V5Anchor(owner,device,token)
                SELECT ?1,?2,?3 WHERE (?4=?5 OR EXISTS (SELECT 1 FROM V5Anchor WHERE owner=?1 AND device=?2))
                AND NOT EXISTS (SELECT 1 FROM V5Change WHERE owner=?1 AND device=?2 AND op='revoke')
                ON CONFLICT(owner,device) DO UPDATE SET token=excluded.token WHERE token=?4 OR token=excluded.token",
                vec![json!(owner),json!(device),d["token"].clone(),d["previous"].clone(),json!(EMPTY)]).await?;
            if touched != 1 {
                return Err(conflict());
            }
            Ok(json!({"success":true}))
        }
        "v5:claim"
            if exact(d, &["device", "address", "target"], &[])
                && protocol::public_key(s(d, "address"))
                && protocol::hash(s(d, "target")) =>
        {
            let (peer, target) = (s(d, "address"), s(d, "target"));
            auth::require_active(ctx, peer, true).await?;
            active(ctx, peer, target).await?;
            // A single statement owns selection and consumption, including two concurrent claims.
            let row=first(ctx.db,"UPDATE V5Prekey SET claimed=1 WHERE owner=?1 AND device=?2 AND claimed=0
                AND id=(SELECT MIN(id) FROM V5Prekey WHERE owner=?1 AND device=?2 AND claimed=0 AND expires>?3)
                AND NOT EXISTS (SELECT 1 FROM V5Change WHERE op='revoke' AND ((owner=?1 AND device=?2) OR (owner=?4 AND device=?5)))
                AND NOT EXISTS (SELECT 1 FROM RetiredIdentity WHERE publicKey IN (?1,?4))
                RETURNING entry",vec![json!(peer),json!(target),json!(ctx.now),json!(owner),json!(device)]).await?;
            let key = row.ok_or_else(|| {
                Error::new(
                    409,
                    "No v5 prekeys available. Reconnect the recipient device.",
                )
            })?;
            Ok(json!({"success":true,"key":key["entry"]}))
        }
        _ => Err(invalid()),
    }
}
// Call signalling has a separate signed transport ID. Its v5 packet carries
// an independent ID, so check both owners and the live roster without binding
// that ID to the transport sequence. Leave ordinary v4 calls off the D1 path.
pub(crate) async fn check_call_signal(ctx: &Context<'_>, signal: &Value) -> Result<()> {
    let sender = s(signal, "sender");
    let recipient = s(signal, "recipient");
    if !migration::selected(ctx.config, sender)? && !migration::selected(ctx.config, recipient)? {
        return Ok(());
    }
    let data = json!({"recipientPubKey":recipient,"encryptedData":signal["encryptedData"]});
    check_packet(ctx, sender, &data).await?;
    Ok(())
}

pub async fn check_packet(ctx: &Context<'_>, sender: &str, data: &Value) -> Result<bool> {
    let recipient = s(data, "recipientPubKey");
    let parsed = serde_json::from_str::<Value>(s(data, "encryptedData")).ok();
    let is_v5 = parsed.as_ref().is_some_and(|p| p["version"] == 5);
    if !is_v5 {
        if migration::selected(ctx.config, sender)? || migration::selected(ctx.config, recipient)? {
            return Err(Error::new(
                409,
                "Update Serotine and complete the v5 upgrade on this device before sending.",
            )
            .with_code("V5_REQUIRED"));
        }
        if first(
            ctx.db,
            "SELECT 1 FROM V5Change WHERE owner IN (?,?) LIMIT 1",
            vec![json!(sender), json!(recipient)],
        )
        .await?
        .is_some()
        {
            return Err(Error::new(409, "This conversation requires Serotine v5."));
        }
        return Ok(false);
    }
    let p = parsed.ok_or_else(invalid)?;
    let source = s(&p, "source");
    if !(ctx.config.v5_preview || ctx.config.v5_migration)
        || !exact(
            &p,
            &[
                "version",
                "suite",
                "sender",
                "recipient",
                "source",
                "id",
                "localHead",
                "peerHead",
                "targets",
                "iv",
                "header",
                "body",
            ],
            &[],
        )
        || s(&p, "suite") != "Serotine-v5/PQXDH-SPQR-1"
        || s(&p, "sender") != sender
        || s(&p, "recipient") != recipient
        || !protocol::id(s(&p, "id"))
        || data.get("id").is_some_and(|id| id != &p["id"])
        || !protocol::hash(source)
        || protocol::decode_base64(s(&p, "iv"), 12).is_none()
        || s(&p, "header").len() < 32
        || s(&p, "body").len() < 24
    {
        return Err(invalid());
    }
    let mut targets = Vec::<String>::new();
    for (owner, head) in [(sender, "localHead"), (recipient, "peerHead")] {
        let changes = rows(
            ctx.db,
            "SELECT device,op,head FROM V5Change WHERE owner=? ORDER BY revision",
            vec![json!(owner)],
        )
        .await?;
        let mut devices = std::collections::BTreeSet::new();
        for row in &changes {
            if row["op"] == "add" {
                devices.insert(s(row, "device").to_string());
            } else {
                devices.remove(s(row, "device"));
            }
        }
        if devices.is_empty()
            || changes.last().is_none_or(|row| row["head"] != p[head])
            || owner == sender && !devices.contains(source)
        {
            return Err(conflict());
        }
        targets.extend(devices);
    }
    targets.sort();
    targets.dedup();
    targets.retain(|t| t != source);
    if json!(targets) != p["targets"] || targets.is_empty() && sender != recipient {
        return Err(invalid());
    }
    Ok(true)
}
