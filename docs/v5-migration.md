# Migrating regular Serotine accounts to v5

This is an experimental release mode for the regular web messenger. The ordinary build stays on v4. This mode uses the [preview session provider](v5-preview.md) with the existing addresses. It has no independent security review. It leaves the separate peer edition and installed binaries unchanged. Use a qualified browser from the upgraded origin for each identity.

## What changes for users

During a two-account canary, only the two selected addresses can enroll. Both must use v5, even before their first device has finished enrollment. Other addresses can still exchange v4 with each other. Use dedicated test accounts because they will be unable to message people outside the canary. Once the full migration starts, the relay rejects new v4 messages, events and legacy signals even between two old clients. Stored data keeps its existing retention rules. No server job can sign a device onto an account. Its private keys are on the device.

On first open, a new, returning or restored browser collects retained messages before exporting a password-encrypted recovery file. Keep this file and its password. Select the downloaded file again so the browser can verify its contents locally. The device checks its existing address binding, verifies a fresh witness majority for the previous directory, signs its own enrollment, publishes prekeys and checks the new directory with the witnesses. Reloading resumes the same confirmed device. A restored backup requires a new installation. Revoked installations cannot enroll again using their old device record.

If an upgrade stops, keep the browser data, saved recovery file and password. Retry in that profile after connectivity returns. An address can have up to four live installations. A second device with different account keys needs a backup from the original upgraded device. A contact who has never opened the upgraded app cannot receive v5 messages. Retry pending sends when both parties are enrolled. Older encrypted history stays in its original format. Backups exclude live ratchet state, cached remote file bytes and Backpack files.

## Rehearsal

Use the [Rust runtime prerequisites](rust-runtime.md), Node 24, npm ci and Playwright Chromium. Run sequentially in an isolated checkout. The commands overwrite the build outputs with synthetic witness pins. Never publish those outputs.

```sh
npm run test:v5-preview -- --migration --canary --calls
npm run test:v5-preview -- --migration --relay-only
npm run test:v5-preview -- --migration --worker --relay-only
npm run test:v5-preview -- --migration --worker --canary --calls
npm run deploy:check
```

The browser test starts on v4 and keeps the same database and origin through each restart. The canary variant checks that two other accounts still exchange v4 while the selected pair upgrade, restore and exchange v5. It then switches the entire test relay to migration mode. Omitting `--canary` exercises direct migration in the isolated lab. The Worker variant uses local D1, R2 and Durable Objects. The relay-only tests also exercise refusal of early v4 sends, a missing majority, wrong pins, unauthorized queue access, replay, rollback and a lost enrollment acknowledgment.

The browser also sends concurrently from two tabs. The local `--calls` option uses simulated microphones, disables external STUN and TURN, and checks for real inbound RTP at both ends. The migration policy applies to one-to-one and room call signaling too. Physical device and managed network trials remain separate.

The group contract is per member. Verify signed invitations, acceptance, current membership and epoch, exact active installation lists, offline delivery and removal. Refuse one member's send and confirm that only that member is retried with the original ciphertext. A successful delivery to one member can stand while another remains unconfirmed. Removing a device excludes future deliveries to it. It cannot invalidate an account backup or erase prior messages.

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

## Hosted staging

Start with a clean checkout of the reviewed revision. Confirm the staging origin, separate Worker, D1 database, R2 bucket, Durable Objects and witness services with the deployment owner. The checked-in `wrangler.rust.toml` names production resources. Use only the approved isolated configuration for staging. Keep synthetic test outputs, production pins, private operator state and real account backups out of staging.

Set `STAGING_ORIGIN` to the approved bare HTTPS origin, `STAGING_WORKER` to its Worker name, `STAGING_D1_DATABASE` and `STAGING_D1_ID` to the staging database name and UUID, and `STAGING_R2_BUCKET` to the staging bucket name. Keep these values outside Git. Set `SEROTINE_BUILD_REVISION` to the full output of `git rev-parse HEAD`. Start with a v4 baseline on an **empty** staging installation only. Leave all v5 flags unset, run `npm run build` and `node scripts/v5-staging.mjs v4`, then use the approved staging deployment path and create the dedicated test accounts with history. Skip this baseline if the staging installation already has v5 enrollments.

For the staging build outside Workers Builds, leave `SEROTINE_V5_PREVIEW` unset. Set `SEROTINE_V5_MIGRATION=1` and `SEROTINE_V5_WITNESS_KEYS` to the ordered, comma-separated authenticated staging public points. Set `SEROTINE_V5_CANARY_HASHES` to the two comma-separated staging address hashes for the first phase. Unset it for the second. For native Rust rehearsals supply the same migration, pins and canary variables at runtime. Never set the Workers Builds flags manually.

Run `npm run build` after each selection change. Run `node scripts/v5-staging.mjs canary` for the pilot or `node scripts/v5-staging.mjs migration` for the full staging rollout. The command checks the browser and Worker build markers against HEAD and the selected phase. It prepares a separate snapshot under `.wrangler/`, uses Worker-local Durable Objects and runs Wrangler with `--dry-run`. It refuses the checked-in production storage, known production origin and any shared witness point already in the release file.

The dry run cannot confirm control of the domain, resource ownership, other production aliases or service independence. Confirm the account, route, bindings and witness operators against deployment records. For a custom domain, arrange its routing separately. Use the staging operator's approved release path with the snapshot's explicit `wrangler.json`. The ordinary deploy scripts target production. Keep staging outputs private and isolated. After each v5 phase, from the same checkout and environment, check the public Worker and browser.

```sh
node scripts/verify-v5-deployment.mjs "$STAGING_ORIGIN" "$SEROTINE_BUILD_REVISION" staging
```

The read-only check compares the expected commit and settings with health and HTML, then checks the application and recovery entry points against the served asset manifest. A matching origin can still serve inaccurate metadata. Confirm the deployment ID and source revision independently in the deployment service. Keep origins bare, with HTTPS and no trailing slash.

Repeat the rehearsal on real supported desktop and mobile hardware. Test upgrading from a previously loaded page, saving and reopening a file on disk, restore into a clean profile, offline return, concurrent sends, calls, attachments, groups, device removal and key storage across restart. Record the OS, browser, hardware, revision and result on the release PR. Check witness throughput, receipt freshness, rate limits and alerts under expected load. Rehearse a rollback to a compatible v5 version with enrolled accounts. Resolve independent provider, wire format, threat model and migration review findings before production.

## Production sequence

Use the [Workers Builds release path](rust-runtime.md) on `main`. A successful main build can switch live traffic. Leave [the release file](../config/v5-release.json) disabled until staging, physical qualification, authenticated production witness services, independent review and release approval are recorded. Keep v5 dashboard overrides unset. Conflicting settings stop the build. PR builds validate the file without selecting production keys.

1. Prepare two approved, disposable production v4 accounts with known history. Calculate SHA-256 over each canonical public address as lowercase UTF-8 hex text including the leading `04`, without a newline. Encode the digest as 64 lowercase hex characters. Hashes can be matched to known addresses. Obtain approval for their publication and keep private account data out of Git.
2. In one reviewed change set `migration` to `true`, `witnessPublicKeys` to the ordered list of two to eight authenticated uncompressed P-256 public points and `canaryAccountHashes` to exactly those two distinct digests. The Worker and browser use the same selection. Confirm the signed release revision, deployment ID and UTC time. From a checkout of that exact deployment run the public check below.
3. On both accounts verify retained history and address, recover from a saved file into a clean profile, exchange v5 in both directions, reload and repeat with one offline. Confirm fresh witness majorities and absence of unexpected errors. Record redacted results and deployment evidence on the same PR. Stop if any check fails.
4. Only after verification, remove `canaryAccountHashes` in a second reviewed release, retaining `migration: true` and the same witness pins. This retires v4 writes immediately. Repeat the deployment check for the new revision. Verify refusal from a stale v4 client, a returning offline user's upgrade and new v5 exchange and recovery. Monitor errors, witness lag and delivery, and record the final revision and deployment ID.

```sh
node scripts/verify-v5-deployment.mjs "$PRODUCTION_ORIGIN" "$DEPLOYED_SHA" production
```

After enrollment, maintain a compatible v5 rollback with the same scope and pins. Once other accounts have enrolled, rolling back to the two-account selection is unsafe. Preserve storage, account bindings, directory changes, device checkpoints and retirement records. Never revert to v4-only service, delete history or bulk-mark offline users as upgraded.
