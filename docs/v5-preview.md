# Serotine v5 messaging preview

**Use disposable test identities only.** The normal build uses v4. This preview has no independent security review. Enrolling an account writes a permanent minimum protocol to the test relay. A client on the same relay that still uses v4 cannot send to or from that account.

## Run the isolated tests

Use the repository Rust toolchain, Node 24, the pinned npm dependencies and Playwright Chromium. The following commands build the app and create disposable local storage, two witness keys and synthetic accounts. Run them sequentially because the builds share output paths.

```sh
npm ci
npx playwright install chromium
npm run test:v5-preview
npm run test:v5-preview -- --worker
npm run test:v5-preview -- --installed
npm run test:v5-preview -- --relay-only
npm run test:v5-preview -- --worker --relay-only
node --test tests/v5-preview.test.cjs tests/full-backup.test.cjs
cargo test --workspace --locked
cargo test --manifest-path client-core/Cargo.toml --features v5-preview --locked
```

The relay-only option exercises the compiled Wasm, WebCrypto and the real server using in-memory IndexedDB. It checks both signatures, a missing witness majority, repeated prekey publication, downgrade refusal, retries, replay rejection and restoration of an obsolete local checkpoint.

The first command in the preview suite uses the native Rust server with SQLite. The Worker variant uses local workerd, D1, R2 and Durable Objects. The installed variant uses the bundled renderer with a simulated native host, a fresh WebView context and the real local Rust relay. It cannot qualify a physical device or the host OS keystore. Rebuild with the preview variables unset before testing the default client. Keep preview output out of release artifacts.

## What changes for a tester

Open **Account and settings → Backups and linked devices → Security** in a preview build. Sync all devices and resolve pending sends first. Confirm the identity is disposable. Choose a recovery password and save the encrypted download. The client decrypts and validates the generated file in memory before adding the installation. The browser cannot verify that a download reached permanent storage. Test the saved copy in a second profile before relying on it.

Each installation gets a distinct ratchet identity. Restoring a v5 backup preserves the account address, contacts, local history and minimum protocol. Link the restored profile separately. An old v4 backup lacks the local v5 requirement, so the relay also enforces enrollment. A new device receives future messages. Previously sent ciphertext has no key for it. Never copy a live ratchet database between devices.

**Check linked v5 devices** lists installation fingerprints. Confirming removal excludes that installation from subsequent recipient lists. It cannot delete data that was already delivered. A holder of the account backup can authorize a new installation. Loss of the account keys requires a new identity and contact verification.

## Implementation and trust boundaries

- The [Rust session engine](../client-core/src/v5.rs) pins rusty-ratchet 0.2.0 in the preview feature. Initiation requires the provider's PQ prekey mode with ML-KEM-1024. Stored sessions require its SPQR state. An internal provider version does not select the Serotine envelope version. No Signal interoperability claim is made.
- A fresh AES-256-GCM body key is bound to account addresses, source device, target set, directory heads, nonce and event ID. Each destination gets a ratcheted copy of the key and associated-data digest. The other installations of the sender receive independent copies. The originating installation already has its local copy. The existing account-level hybrid encryption protects the ratchet frames under a v5 domain. Account addresses, device identifiers, message sizes, timing and directory revisions remain visible to the relay.
- The [Rust relay](../crates/serotine-core/src/v5.rs) authenticates requests, stores a signed append-only device history, atomically consumes short-lived prekeys and checks an exact active target set. Durable event inserts recheck both directory heads in the insert statement. A repeated delivery ID is idempotent. Existing group invitations, signatures and epoch rules remain in effect. Delivery is still committed separately for each member.
- The browser serializes writers using Web Locks. It commits an encrypted device state and retry or incoming record together in IndexedDB, then compares a digest against the relay. Interrupted acknowledgement can reuse that same digest. A conflicting state stops messaging. This check trusts the relay to remember the latest digest. A coordinated rollback of the relay and client remains outside the guarantee.
- The browser uses a non-extractable WebCrypto key. Installed development builds use the existing host-encrypted atomic snapshot for device key material and encrypted records. The WebView needs access to the key while the app runs. The tests cannot show that a compromised renderer is safe.
- [Rust recovery](../client-core/src/recovery.rs) runs in a single-use worker. The v2 full-backup format fixes Argon2id v19 at 64 MiB, three passes and four lanes, then uses AES-256-GCM-SIV with a fresh salt and nonce. V1 full backups and older identity exports remain readable. The backup excludes the private session state and pending prekeys.
- Limits include four active devices per account, 64 directory changes, 128 retained prekey slots per device, a seven-day prekey lifetime, and the existing event size limit. Large messages may exceed that limit during session creation. The pilot should stop rather than silently omit a destination.

## Witness operation for an isolated pilot

The test launcher creates both observers on one machine. For separate operators, each operator initializes a fresh private directory on their own host. Only the public point printed by this command is shared.

```sh
node scripts/v5-witness.mjs init /private/observer-state
```

Set SEROTINE_V5_WITNESS_KEYS to the same comma-separated list of two to eight distinct public points at build time and on the isolated relay. Enable SEROTINE_V5_PREVIEW=1 on both. An unpinned browser preview can operate only on loopback. The installed preview requires pins and a development build. Every observer needs a protected local SQLite history, an accurate clock and an explicit list of enrolled test addresses.

```sh
node scripts/v5-witness.mjs observe /private/observer-state "$PILOT_ORIGIN" "$ADDRESS_ONE" "$ADDRESS_TWO"
```

Run observation after enrollment or removal and repeat it within the 60-second receipt window, for example every 20 seconds. Each observer verifies the P-256 account binding, both P-256 and ML-DSA-87 signatures on each change, device membership and all previously stored checkpoints. It persists the new checkpoint before signing. The client requires a fresh strict majority covering the exact address, revision, head and account key fingerprint. Relaying a repeated signature cannot create another vote. On divergent history, preserve the observer database, pause the pilot and compare histories. Never clear pins to bypass an error.

## Release work

This profile retains the existing account address and authentication system. The [nine-family native experiment](../experiments/protocol-v5/rust/README.md) and [dual-root reference](v5-reference-integration.md) have separate wire formats. Neither is selected by this preview. Replacing addresses requires a reviewed root-key transition, signed mappings, explicit contact consent, verified recovery and a staged retirement plan.

Before any production rollout, qualify the provider and wire format independently, test cross-language vectors and malformed input, review the threat model, qualify real mobile and desktop key storage, and run physical-device recovery, capacity, call, attachment and concurrency trials. Account-level revocation, whole-group atomicity, independent production witnesses, monitoring, release signing and a coordinated migration still require work. The preview never schedules a deployment or retires an existing production identity.
