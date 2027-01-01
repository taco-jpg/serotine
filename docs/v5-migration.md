# Migrating regular Serotine accounts to v5

This is an experimental release mode for the regular web messenger. The ordinary build stays on v4. This mode uses the [preview session provider](v5-preview.md) with the existing addresses. It has no independent security review. It leaves the separate peer edition and installed binaries unchanged. Use a qualified browser from the upgraded origin for each identity.

## What changes for users

When the migration release starts, the relay rejects new v4 messages, events and legacy signals even between two old clients. Already stored data keeps its existing retention rules. No server job can sign a device onto an account. Its private keys are on the device.

On first open, a new, returning or restored browser collects retained messages before exporting a password-encrypted recovery file. Keep this file and its password. Select the downloaded file again so the browser can verify its contents locally. The device checks its existing address binding, verifies a fresh witness majority for the previous directory, signs its own enrollment, publishes prekeys and checks the new directory with the witnesses. Reloading resumes the same confirmed device. A restored backup requires a new installation. Revoked installations cannot enroll again using their old device record.

If an upgrade stops, keep the browser data, saved recovery file and password. Retry in that profile after connectivity returns. An address can have up to four live installations. A second device with different account keys needs a backup from the original upgraded device. A contact who has never opened the upgraded app cannot receive v5 messages. Retry pending sends when both parties are enrolled. Older encrypted history stays in its original format. Backups exclude live ratchet state, cached remote file bytes and Backpack files.

## Rehearsal

Use the [Rust runtime prerequisites](rust-runtime.md), Node 24, npm ci and Playwright Chromium. Run sequentially in an isolated checkout. The commands overwrite the build outputs with synthetic witness pins. Never publish those outputs.

```sh
npm run test:v5-preview -- --migration
npm run test:v5-preview -- --migration --relay-only
npm run test:v5-preview -- --migration --worker
```

The browser test starts on v4, leaves one message at the relay, restarts the same database and origin in migration mode and upgrades both browsers. It tries the wrong backup first, checks the original addresses and history, exchanges new messages both ways and reloads. The protocol tests exercise the Rust server and the Worker with isolated D1 storage, including refusal of early v4 sends, a missing majority, wrong pins, unauthorized queue access, replay and rollback.

## Independent operators

Use two to eight independent, continuously running witness services. Each operator installs the locked dependencies, uses a dedicated account, a synchronized clock and a persistent private directory outside the checkout. Run the following once per operator. Exchange only the printed public point over an authenticated channel. Keep the private key and SQLite history on that operator's host.

```sh
umask 077
node scripts/v5-witness.mjs init /var/lib/serotine/witness
```

The relay accepts signed work requests only from pinned operators. To run the service under a supervisor with automatic restart, set SEROTINE_ORIGIN to the exact HTTPS origin without a trailing slash. Use separate keys and state for each environment.

```sh
node scripts/v5-witness.mjs serve /var/lib/serotine/witness "$SEROTINE_ORIGIN"
```

Each operator sees public account addresses, public keys, device changes and activity timing. Work expires after three minutes of inactivity. Witnesses retain their own directory checkpoints. They validate both signatures and commit the checkpoint before attesting. A strict majority must confirm the same address, key binding, revision and head within 60 seconds. With two witnesses, both must respond. Monitor the process logs for refusals, clock errors and lag. Preserve divergent histories for investigation. Do not delete pins to restart service.

## Release coordination

For automatic Cloudflare Workers Builds, leave [config/v5-release.json](../config/v5-release.json) disabled until independent operators are running and their public keys have been authenticated. In one reviewed change, set `migration` to `true` and put the ordered list of two to eight public points in `witnessPublicKeys`. Use lowercase uncompressed P-256 hex beginning with `04`. Keep all private keys on the operators' hosts.

The automatic build on `main` uses this file for both the Worker and browser. It needs no dashboard changes with the v5 environment variables unset. Conflicting build settings stop that release. Pull requests validate the file without selecting the production keys. Keep the same configuration in subsequent releases.

For manual builds, use a fresh checkout of the reviewed commit. Supply the same ordered, comma-separated list as SEROTINE_V5_WITNESS_KEYS. Keep SEROTINE_V5_PREVIEW unset. Set SEROTINE_V5_MIGRATION=1 only on the intended migration build. For the native Rust server, supply both migration variables at runtime too. The Worker build cross-checks the compiled public keys against the browser build.

```sh
npm run build
npm run deploy:check
```

Rehearse the actual deployment with isolated storage and independently operated witnesses before switching traffic. Verify that users can enroll and recover on supported devices and that existing clients can download the update. Complete independent security review and check service capacity, including rate limits for witness reads. Preserve relay storage, account bindings and retirement records. The release procedure is in the [runtime guide](rust-runtime.md). After any enrollment, keep a compatible v5 release available for rollback. A v4-only rollback cannot serve enrolled accounts. Never reset device checkpoints, remove V5Change records or bulk-mark offline accounts as upgraded.
