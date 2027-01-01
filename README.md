# Serotine

Browser-based, end-to-end encrypted messaging with device-local identities. No email address or phone number is required.

**[Pair inside an existing chat](docs/peer-delivery.md#in-the-regular-inbox)** from **More options → Delivery settings → Pair devices**. Both people use their existing identities and exchange setup codes privately. Direct messages and files bypass the relay. Other chats and account sync continue as usual.

**[Use Serotine without a server](docs/peer-delivery.md)** for direct one-to-one messages and files while both people are online. Run `npm run build:portable` for a standalone HTML file or `npm run build:peer` for an assets-only site. Neither build needs Cloudflare or writes to a server database. The regular edition uses an authenticated relay for offline delivery, calls and groups.

**Upgrading an existing address?** Sync pending messages first. The new [post-quantum messaging protocol](docs/post-quantum.md) requires updated clients and a fresh backup from the first upgraded device. Verify contact fingerprints under **Backups and linked devices → Security**.

Direct voice/video calls, group calls, and community voice channels are described in [SIP 3 calling](docs/SIP-3-calling.md), including call privacy, WSS signaling, direct WebRTC/STUN routing, and browser support checks.

## V5 test build

The [v5 preview guide](docs/v5-preview.md) covers the Rust session engine, local D1 tests, device recovery and directory witnesses. Use disposable identities. The default build stays on v4.

The [account migration guide](docs/v5-migration.md) covers a coordinated switch to v5 for all regular web users. The rehearsal uses disposable accounts and a separate relay.

## Rust runtime

The regular messenger now has a Rust server, with a native executable and a Cloudflare Worker compiled to WebAssembly. The relay, request authentication, key directory, group admission, retention, files, call and room coordination, direct signaling, WebSocket state, and storage maintenance live in `crates/serotine-core`.

The browser and installed renderer share a Rust WebAssembly client for the inbox, group membership, private-message controls, v4 envelopes, file transfers, call signaling and selected views. The opt-in v5 build also uses Rust for per-device packets and recovery. React, browser APIs and the native shells still provide the platform integration. See [Rust components and checks](docs/rust-port.md).

| Component | Source |
| --- | --- |
| Protocol and application services | `crates/serotine-core` |
| Native HTTP/WebSocket server, SQLite and private object files | `crates/serotine-server` |
| Cloudflare Worker, D1/R2 and existing Durable Objects | `crates/serotine-worker` |
| Static browser entry and navigation adapter | `browser` |
| Rust browser client and interoperability tests | [client-core](client-core/README.md) |
| Native v5 experiment, offline only | [v5 Rust implementation](experiments/protocol-v5/rust/README.md) |
| Build, deployment and migration notes | [Rust runtime guide](docs/rust-runtime.md) |

## Installed apps (SIP-10)

Development client source and build instructions for Android, iPhone/iPad, Windows and macOS are in [native/README.md](native/README.md). These bundled clients are pending platform build results, signing and physical-device qualification. See [SIP-10 implementation and release gates](docs/SIP-10-apps.md) for limits and outstanding acceptance checks.


For a separately hosted, independent managed assistant identity, see the experimental [hosted Serotine endpoint and connector](hosted-bot/README.md). It is distinct from the local wake prototype and does not include a verified Dot trigger or production deployment.

## Conversations

Selected-message sharing, Force P2P, private profiles, explicit group invitations, and server retention behavior are documented in the [SIP 8–18 implementation guide](docs/SIP-8-18.md).

- **Plugins:** open **Inbox settings → Plugins** to enable optional first-party features after reviewing their permissions. Private Chat requires compatible support from both participants. AI Summary adds a local `/summarize` workflow: review the selected ordinary text and confirm before it is sent to Cloudflare AI. Results stay local unless you explicitly send them. See [plugin behavior, privacy, and deployment setup](docs/SIP-5-7-plugins.md).
- **Appearance:** choose Light, Dark, or System from the theme button. Open **Palettes & custom themes** for Default, Forest, Ocean, Lavender, Rose, and Monochrome palettes or to create your own. Custom themes have separately editable light and dark colors, a conversation preview, readability feedback, and local saving. Import/export shares only palette colors and a name; imported themes open in the preview before applying. **Restore default palette** stays available, and the editor uses readable built-in controls. Appearance mode, palette, and compactness are independent. The desktop sidebar collapses into a conversation rail and remembers its width preference. Compact message spacing and a single composer toolbar leave more room for messages and media.
- **Delete individual messages:** open a message’s actions and choose **Delete for me…**, then confirm. This removes that message and its attachment from this device’s saved history, search, pins, and shared-file list. Other participants and independently linked devices retain their copies. Deletion markers travel in full backups and prevent replay or importing an older backup from restoring removed content.

- **Group chats:** create a named group and invite contacts. Invitees become members only after explicit acceptance; invitations expire after seven days. The creator manages membership and can terminally dissolve the group. Ordinary members can leave. Groups support up to twenty people.
- **Inbox:** all conversations receive messages while Serotine is open, with unread counts and recent-message previews. Unknown people appear in message requests.
- **Pick up where you left off:** inbox order follows message activity; opening or reading a chat does not move it to the top. Serotine remembers the last conversation or community and each community’s last channel after a reload. Direct links and invitations take priority, and Back to chats still opens the inbox. These preferences stay in this browser, separately for each identity; archived, blocked, missing, or departed destinations are not reopened automatically.
- **Archive and delete chats:** open a chat's options menu in the inbox or conversation header, including for left groups and retired contacts. Archive hides the chat from the inbox and notifications while keeping its history; use the Archived view to restore it. Delete asks for confirmation and removes saved messages and files on this device, keeping contacts and group membership unchanged. New messages can start the chat again; sync and old-backup imports do not bring back deleted history. These preferences travel in full backups but do not automatically sync to other devices.
- **Notifications:** explicitly enable browser notifications, then choose all messages, mentions only, or muted for each conversation. Notifications use a generic preview. Serotine must remain open; this release does not include closed-app push delivery. An experimental [local wake bridge](docs/wake-bridge.md) can send generic notices through a verified email destination while a separate trusted companion client remains online.
- **Private chats:** enable the Private Chat plugin on both participants' browsers, then open Private chat, check support, and choose 5 minutes, 1 hour, or 24 hours. Compatible participants use that timer for new text messages, measured from sending. Private text has no saved draft, search result, link preview, pin, reply, or backup copy. Files, polls, and mentions are unavailable while private mode is on. Turning the mode off leaves existing private messages on their original timers. Disabling the plugin preserves existing cleanup and prevents private sends from silently becoming ordinary messages.
- **Access keys:** Share access key sends an exact credential through the existing signed, end-to-end encrypted direct transport, with an expiry even when private chat is off. Check the displayed recipient address with the person through a trusted channel. The key is masked until explicitly revealed, can be copied, and hides again after 30 seconds or when the window loses focus. Serotine does not validate or revoke the credential at its issuer.
- **Destroy private history:** either participant can confirm a signed request to remove earlier private messages and access keys from this conversation. Updated clients remove them when the request arrives and reject delayed replays. Ordinary history stays available. Private expiry and destruction also remove the local stored payloads; closed/suspended browsers perform cleanup when they next run.
- **Mentions:** type `@` in the message box to search conversation members. Use arrow keys and Enter/Tab, or click a result, to insert a mention. Editing or deleting its text removes that notification target. Mentions display using your local contact names; your own appear as `@You` by default. Choose **Inbox settings → Private nickname** to change your name on this browser only. This nickname is scoped to your identity and is never sent to others or included in backups. New selected mentions send public addresses instead of local names; existing address-based mentions also display with your local names.
- **Replies and pins:** reply to a particular message, jump to the original, and keep important messages in the pinned panel.
- **Editing and receipts:** edit your own text with an edited label. Direct chats distinguish sending, relay confirmation, delivery, and optional read receipts. Groups and communities show sender-local Pending/Sent/Failed state without durable per-person delivered/read receipts.
- **Shared files and links:** browse a conversation's attachments and links together. With encrypted file storage configured, direct chats, groups, and community text channels support files up to 1 GiB each. Files are encrypted in bounded 4 MiB parts, authenticated before opening or downloading, and retained only for delivery: direct/private-group files are reclaimed after verified durable receipt by the intended recipients, with a seven-day fallback expiry. Community files expire after 30 days. Files cached on this device remain readable after server cleanup; clearing that cache can make them unavailable. Keep independent copies of files you need. Without file storage, the legacy relay supports up to 50 MiB, with smaller limits for large groups. Images and uploaded GIFs display at a useful size; tap or click to open the larger viewer. Supported videos play inline with playback controls, including on phones. Audio has inline controls; unsupported formats retain a download option.
- **GIF search:** the GIF button searches GIPHY and inserts the selected GIF into your draft for explicit Send. GIPHY GIFs load automatically inline as they approach the visible conversation; Hide GIF and Show GIF control individual previews. Searches and loaded GIFs contact GIPHY directly; the relay receives only an encrypted message containing the GIF reference. Search uses the G content rating. See the one-time app key setup below.
- **Backpack:** save frequently used files and GIFs in this browser, then search, rename, remove, or queue them from any conversation under the same identity. It holds up to 100 files, 5 GiB total per identity, and 1 GiB per file, subject to available browser storage. Existing saved files migrate automatically; opening Backpack reads metadata without loading every file into memory. Files survive reloads but are not included in backups or synchronized to linked devices. Keep original copies: clearing site data or browser eviction can remove them.
- **Adding files:** drop files anywhere in the open chat, paste files into the message box, or use Attach. Up to eight files can wait in the preview queue. Encrypted uploads start while you keep typing; Send waits for readiness, then shares the file and current caption together. Recipients receive no file key or message before Send. Remove cancels an unsent upload; abandoned drafts expire after 24 hours. Without configured file storage, files are prepared locally and transfer only after Send. Pending selections do not survive navigation or reload.
- **Auto compact files:** an optional browser-local setting losslessly compresses supported files to `.gz` when it saves at least 5% and 1 KiB. Recipients extract the downloaded archive. Photos, audio, video, and common compressed formats keep their original format. Source files up to 50 MiB can be compacted if the result fits the conversation’s send limit.
- **Contact QR codes:** open **Invite a friend** to show or save a QR image containing your exact full public address. In **Add contact** or a group's **Invite a member**, choose **Scan QR code**, then **Use camera** or **Upload QR image**. Review the scanned address and press Add; scanning never automatically saves a contact or joins a group. Existing public addresses and invitation links still work, and conversation settings show each contact's QR code.
- **Search:** search all locally saved messages, filenames, and links, then jump to the matching conversation. Conversation search remains available.
- **Polls:** create a question with options and let each participant choose or change their vote.
- **Voice messages:** record, preview, send, or cancel an audio message. Microphone access is requested only when recording. Voice messages use the same attachment size limit.
- **Message yourself:** your own address opens a normal conversation. Send yourself text, files, links, and voice messages using the normal composer.
- **Backups and linked devices:** export a password-encrypted full backup containing identity, contacts, legacy history, message events, legacy attachment chunks, remote attachment descriptors, and preferences. Remote file contents and Backpack files are not embedded; restoring a descriptor does not extend its server retention. Restore it on another device to link that device and synchronize retained incoming and outgoing events.
- **Phones and tablets:** inbox and conversation views fit narrow screens, dialogs scroll within the visible viewport, and the composer adjusts for the on-screen keyboard and device safe areas. Touch controls remain accessible without hover.
- **Message requests and blocking:** accept unfamiliar senders, block them, or unblock them later. Muted and unaccepted conversations do not generate notifications.
- **Math and code:** open the message tools and choose **Math** or **Code** to insert formatted content. Both editors render a live preview, and the draft preview updates as you type. Ordinary dollar amounts such as `$4` and `$5` stay plain text. Explicit math delimiters and fenced code remain supported; user HTML and trusted math commands are not executed.

Drafts stay local to each browser and conversation. Backups do not include drafts. Keep a tab open if it warns that a draft could not be saved. Failed outgoing events remain locally available for explicit retry, retaining their original IDs and recipient lists.

## Communities (SIP 1)

Open **Communities** in the inbox sidebar to create an invitation-only community or preview a shared invitation. Communities support up to 20 members and eight channels, including announcement channels where only owners and moderators may post. They appear as full-size Inbox rows and support the shared-chat composer, files and inline media, voice notes, GIFs, replies, mentions, editing, local message deletion, pins, polls, channel search, and saved drafts. Private groups are not converted automatically.

- Invitations can permit direct admission or require approval. Joining always requires a click and is confirmed only after the owner sends an authenticated membership update. **The owner's Serotine device must be open and connected to process admissions and membership changes.**
- Share the invitation link or its QR code. Invitations expire after seven days by default. Owners can revoke all existing invitations or pause joining.
- New members receive messages sent after admission. Earlier history is not distributed to them.
- The primary owner can assign co-owners, transfer ownership to another member, or delete the community. Co-owners can manage settings, channels, moderators, and ordinary members; their changes are queued for the primary owner to process. Moderators retain reporting, hiding, and member controls. Ownership changes and deletion require the primary owner.
- Each channel has unread counts and notification controls. Messages and preferences are included in the existing full backup.
- Community text is signed and encrypted separately for each recipient through the existing relay. Once a client has synchronized a removal, it stops sending to that address. Removal cannot recall already delivered content, and a stale device may not yet know that membership changed.

Ownership transfer keeps the community ID, channels, and existing history. Previous invitations are revoked; pending requests to the former owner are declined so applicants can use a new invitation. Deletion closes the community after members synchronize and hides its history in cooperating clients; it cannot recall retained copies. Older clients must update before using upgraded communities.

This first stage does not include a public directory, community file uploads, voice rooms, or unbounded membership. All participants need an updated client; older clients reject community events safely. See [the implementation protocol](docs/SIP-1-communities.md).

## Run locally

Install the Rust toolchain pinned in `rust-toolchain.toml`, Node.js 22.13 or newer, and npm. Node builds the browser assets; the running server is Rust.

```sh
npm ci
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.131 --locked
npm run build:client
cargo run --locked -p serotine-server
```

Open `http://127.0.0.1:3000`. The server creates an isolated SQLite database and encrypted object directory under `.serotine/`; it does not connect to production. Use separate browser profiles for different identities. Restore a full backup into another profile to test linked devices.

Use `--listen`, `--database`, `--objects`, `--assets`, and `--public-origin` to change the defaults. Behind an HTTPS proxy, set `--public-origin` to the exact public origin. The default assets directory is `dist/client`.

```sh
cargo test --workspace --locked
npm test
npm run build:client
```

Cloudflare uses `wrangler.rust.toml` and the existing D1/R2/DO bindings. Follow [the Rust deployment guide](docs/rust-runtime.md) before switching an existing deployment. The legacy Next.js implementation remains available for comparison through `npm run dev:legacy` and `npm run build:legacy`.

## Contact QR codes

Contact QR codes contain public addresses only, not private keys, passwords, or backup files. QR generation and image decoding run locally without a QR service. Camera access is requested only after choosing **Use camera**, requires HTTPS (or localhost), and stops when scanning finishes, is cancelled, the scanner closes, or the page is hidden. PNG, JPEG, WebP, GIF, and BMP images up to 10 MiB are supported. Copy/paste remains available when a camera or readable image is unavailable.

## Backups and synchronization

Open **Backups and linked devices** to download an encrypted snapshot, or **Link another device** for transfer instructions. Use a password of at least twelve characters and keep it separate from the backup file. Retype the confirmation field: paste and drag/drop are disabled there, while copying from either field and pasting into the first or restore field remain available. The password cannot be recovered. Existing identity-only backups remain importable, but naturally contain no chat history.

On a phone that already has a different identity, open **Restore**, select the desktop backup, and enter its password. Serotine validates the backup and asks you to confirm **Switch identity and restore**. The previous identity and its chats remain saved separately in this browser; they are not merged into the desktop identity. Previous identities are available in the backup controls. Do not clear site data to get past an identity conflict.

The relay retains new encrypted events for up to seven days; ending a relationship or deleting a space can remove its scoped server data earlier. Each browser tracks its own position in a non-destructive feed that includes both received and sent events. Reading on one device does not remove another device's copy. A new device obtains older history from the full backup and then catches up from the retained feed. A device offline beyond the retention window may need a newer full backup. Contact aliases, notification preferences, and drafts are device-local after the initial transfer.

Private messages and access keys are excluded from full backup exports and imports, even before expiry. Private settings and signed destruction markers contain no message text and are retained. Both participants must use an updated Serotine client; older versions reject the new private event types. Private mode does not prevent screenshots, copied credentials, modified clients, or someone with access to your unlocked browser or identity key from keeping content. Encrypted relay copies follow the same seven-day retention, rather than being erased immediately by a timer or destruction request. The existing encryption uses long-lived identity keys and does not provide forward secrecy; this feature is not an audited credential vault.

Linked devices share the same identity private key. Revoking only one linked device is not supported. If a backup password or identity key leaks, use **Backups and linked devices → Security → Retire old identity and create new address** on the trusted device holding the affected identity. Confirming permanently retires that address on this relay, blocking old keys from authenticated relay operations and rejecting new messages addressed to it. Retirement is signed by the affected identity; no administrator can infer the right identity from a backup password.

Serotine saves the replacement key and the old identity locally before requesting retirement. After the server confirms, it activates the new address and copies contacts. Old chats stay under the old identity for recovery. Existing group membership does not transfer: contacts need your new address, and group administrators must add it. Make a new backup with a fresh password and restore it on your other devices. If the server response is lost, retry on the same browser; the staged replacement key is reused.

Retirement cannot erase downloaded files, prevent offline decryption of an old backup, recall delivered messages, cancel requests already in flight, or revoke access through another server or an established legacy peer connection. Re-encrypting a new backup alone does not invalidate an older one. The retired-address records are permanent security state: retain them when migrating the relay database. Browser storage and exported snapshots contain sensitive information; clearing site data without a usable backup can lose local history.

## Verification

[Lean 4 message safety proofs](verification/README.md) cover the v4 envelope, relay request replay prevention, opt-in v5 directory and journal checks, and the separate offline v5 receive window. Run `bash verification/check.sh` to check the models and `bash verification/compare.sh` to compare them with the implementation.

If messaging reports that a signed request timestamp is ahead of or behind the server, reconnect once to replace a delayed request. If the error persists, enable automatic date and time in the device settings, reload Serotine, and explicitly retry failed messages. On iPhone this is under **Settings → General → Date & Time** ([Apple's instructions](https://support.apple.com/en-us/101619)). The relay accepts signed requests only within 60 seconds of its clock. Time errors show the approximate difference; a request with an invalid signature is reported separately and is never treated as a clock error. A signature failure alone is not a reason to delete browser data or change your address.

```sh
cargo test --workspace --locked
npm test
npm run typecheck
npm run build
```

For the Rust runtime, start the native server and run `SEROTINE_TEST_URL=http://127.0.0.1:3000 npm run test:rust-browser`. Install Chromium with `npx playwright install chromium` if necessary. The older browser suites below retain their explicit Next.js development server for regression comparison. Run `npm run test:browser` for that legacy suite. The smoke test starts a local server and uses synthetic identities to exercise actual D1 traffic, groups, attachments, voice recording, backups, linked browsers, and the mobile layout. `SEROTINE_CHROMIUM_PATH` can point to an existing Chromium executable.

Run `npm run test:relay-origin` for the focused browser transport regression. It uses a local HTTP server, the real relay route, and in-memory SQLite to check that messaging overrides the page's `no-referrer` policy with `strict-origin`. Only the site origin is sent as `Referer`; conversation paths and query strings stay private.

To reproduce the Safari engine failure and verify the fix, install WebKit with `npx playwright install --with-deps webkit`, then run `SEROTINE_BROWSER=webkit npm run test:relay-origin`. This mode requires the original client to reproduce the `Origin: null` rejection before testing the corrected client. The default Chromium run checks compatibility but may not reproduce Safari's original failure.

`npm run test:private` checks two-participant private messaging, exact access-key reveal/copy/hiding, expiry and destruction, draft/search/backup exclusions, narrow mobile layouts, and native clipboard behavior in the backup password fields.

The SIP 8–18 browser suites are `test:sharing`, `test:profiles`, `test:design`, and `test:groups`. Run `test:direct` on a runner that can establish real WebRTC connections; a restricted runner cannot certify direct connectivity. See the [implementation guide](docs/SIP-8-18.md) for scope and deployment checks.

`npm run test:qr` checks exact-address QR display/download, image import, explicit contact/group confirmation, invalid code handling, camera cleanup, and narrow mobile dialogs with synthetic identities. To test the production bundle without starting Cloudflare's development runtime, first run `npm run build:next -- --webpack`, then `SEROTINE_QR_PRODUCTION=1 npm run test:qr`. Camera tests use a controlled video stream; check physical-camera focus and permissions on your target phones before release.

Run `npm run test:appearance` for theme selection, system-theme changes, sidebar collapse, desktop/mobile layout, message actions, and individual-message deletion.

Run `npm run test:palettes` for preset/custom colors, independent light/dark variants, preview cancellation, import/export validation, local persistence, recovery, and narrow-screen theme settings. See [SIP 2 implementation notes](docs/SIP-2-themes.md).

Run `npm run test:cleanup` for desktop and mobile archive/restore/delete controls, reload persistence, deletion confirmation, and protection against replay or old-backup imports restoring deleted history.

Run `npm run test:recovery` separately to exercise the real mobile restore confirmation, identity archives, permanent retirement, and old-device denial with synthetic identities. Run `npm run test:media` for inline images/videos, Backpack persistence, and GIF search/viewing with mocked provider responses. Run `npm run test:uploads` for background staging, captions, cancellation, and recipient downloads against local D1/R2. `npm run test:backpack` checks browser migration and concurrent quota enforcement. Each app browser suite starts its own development server; run them sequentially.

Tests cover the actual Web Crypto and SQLite implementations alongside controlled browser/storage boundaries. They exercise authenticated relay access, replay protection, identity scoping, retained synchronization, group authorization, message controls, attachment integrity, and encrypted backups. Automated tests are not an independent security audit or a substitute for real-device deployment checks.

## GIF provider setup

Create a GIPHY API app in the [GIPHY developer dashboard](https://developers.giphy.com/dashboard/) and set `NEXT_PUBLIC_GIPHY_API_KEY` in the native server environment for development or in your Cloudflare Worker’s **Settings → Variables and Secrets**. The browser can fetch this intentionally public key from the uncached `/api/giphy/config` endpoint at runtime, so a Worker binding also works when the key was absent during the build. The endpoint exposes only this public key; it never exposes other environment variables. Setting the key in the build environment remains supported, but changing an embedded build value requires rebuilding. Do not put a private server credential in this variable. Follow GIPHY's production approval and quota requirements for your app.

Without the key, the GIF picker explains that search is not configured; uploaded GIFs, image/video attachments, and Backpack still work. GIPHY failures show a retry action or an ordinary link. GIF metadata and media are fetched directly from GIPHY when a conversation GIF approaches the viewport, or when searching in the picker. GIPHY can see your IP address and the GIFs you view. The picker does not upload chat history, contact addresses, or Backpack files to GIPHY. Provider GIFs remain references rather than copied assets in Backpack, in line with [GIPHY's integration requirements](https://developers.giphy.com/docs/api/).


## Deployment

Deploy the **Rust WebAssembly Worker** using `wrangler.rust.toml`. Keep the `serotine_db` D1 binding pointed at the existing intended database. `npm run build` needs the pinned Rust toolchain and wasm-bindgen CLI; Cloudflare's build machine has neither, so the build installs pinned, checksummed copies there. Elsewhere, install them as described in [the Rust runtime guide](docs/rust-runtime.md). Create the private `serotine-files` R2 bucket for the `serotine_files` binding, apply migrations through `0009`, and configure retention before deploying this release; see [encrypted file storage setup](docs/large-file-uploads.md). Storage v2 also requires the Durable Object migration and payload lifecycle setup in [D1 write reduction and rollout](docs/d1-write-reduction.md).

In Cloudflare Workers Builds, open **serotine → Settings → Build** and configure:

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Build command | `npm run build` |
| Deploy command | `npx wrangler deploy` |
| Non-production branch deploy command | `npm run deploy:check` |

On Cloudflare, the build also points `npx wrangler deploy` at `wrangler.rust.toml` (through `.wrangler/deploy/config.json`), so every successful build of `main` publishes the Rust Worker. Anywhere else, a plain `wrangler deploy` still reads `wrangler.toml`, the legacy Next.js server; use `npm run deploy` there.

The default non-production command, `npx wrangler versions upload`, fails with error **10211** when a release adds a Durable Object migration. Cloudflare requires a full deployment to apply that migration. PR branches run the dry-run check to validate the Worker bundle and bindings; production uses the Rust Worker deployment after merge. The check does not publish a preview or apply remote migrations. See Cloudflare's [deployment constraint](https://developers.cloudflare.com/workers/versions-and-deployments/deployment-management/#durable-object-migrations) and [separate branch commands](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/#non-production-branch-deploy-command).

These commands are dashboard settings: committing `package.json` does not replace a previously configured `versions upload` command. Save the settings and retry the build on the updated PR commit. After authenticating Wrangler for a reviewed production release, the local equivalent is:

```sh
npm run deploy
```

The directory migration is additive. The original queue and saved history remain in place. Before deployment, follow the [upgrade and device recovery steps](docs/post-quantum.md). Existing saved messages stay readable. New clients reject older wire packets and cannot recover pending messages encrypted by the previous release.

The compatibility inbox still processes earlier attachment formats carried in authenticated version 4 packets. Existing local attachments, including unconfirmed sends, migrate into the current conversation view and remain included in full backups. New sends support up to 50 MiB using the same 30 KiB chunk format. Larger groups show a lower per-file cap that fits their encrypted delivery copies within the existing relay budgets. Update both participants to send and receive files above the previous 10 MiB limit. Full backups remain capped at 100 MiB, so attachment-heavy history may exceed that backup limit; sending files does not remove history to make a backup fit.

The new retained event log is separate from the legacy acknowledged queue. It uses a monotonically increasing sequence for stable pagination, including multiple senders at the same timestamp. Each sender is limited to 2,000 event writes per minute and 16,000 retained rows totaling 512 MiB of ciphertext. Large transfers automatically pause at the rate limit and resume with their saved recipient confirmations. A large group file creates a separately encrypted copy for each recipient, so it consumes more relay storage than a direct attachment. Full encrypted backups remain capped at 100 MiB.

## Delivery and security

- Public addresses are P-256 keys. Private keys are generated and stored on the device. Relay requests require ECDSA ownership proofs tied to the action, payload, timestamp, and single-use nonce.
- New events and group membership descriptors carry signatures. Version 4 encrypts each copy with a fresh AES-256-GCM key protected by hybrid ML-KEM-1024 and P-384. Both ML-DSA-87 and ECDSA signatures are required. The relay sees routing addresses, timing, and ciphertext sizes, but not message text, group names, polls, or file contents.
- Group membership changes are authorized by the group creator. Events bind their membership version and recipient list. Removed members do not receive messages addressed to the new membership. Previously received history cannot be recalled.
- A relay-confirmed event is not automatically a delivered or read message. Direct chats use separate recipient receipts; read receipts can be disabled. Group/community attachment-completion acknowledgements control storage cleanup only and do not create reader lists.
- Full backups use PBKDF2-SHA-256 with 600,000 iterations, a random salt, and AES-GCM. Restore validates identity ownership and message records before import.
- Ordinary conversations use the retained encrypted event relay for device synchronization. **Force P2P** adds mutually agreed, direct-only encrypted text and files up to 2 MiB, with no relay or TURN fallback. Both participants must keep Serotine open and successfully connect.
- Verify addresses and post-quantum fingerprints through a trusted independent channel. First contact still relies on the original P-256 address. Static identity keys do not provide forward secrecy or a Signal-style ratchet. A compromised device, extension, or served application can expose local plaintext and keys. This is not an anonymity network or independently audited security product.

## Troubleshooting

Do not clear browser data to fix a relay outage. Use the inbox reconnect/sync control, preserve drafts, and retry failed sends after the connection returns. The relay distinguishes missing database configuration, daily database allowances, temporary overload, and incompatible schema. A generic connection error alone does not establish the cause.

A newly deployed version may require one reload. Do not reload while the composer says its only saved copy is in the current tab. Database setup can repair missing tables and indexes, but cannot create a missing Cloudflare binding or fix provider outages.
