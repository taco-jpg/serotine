# Rust components and checks

The default build runs the v4 protocol. The [v5 migration rehearsal](v5-migration.md) uses the same ordered public witness keys in the browser and the Worker. Run `cargo run --locked -p serotine-build -- mode` to inspect the build settings without printing any keys. The [v5 preview](v5-preview.md) is opt-in and intended for disposable identities on a test relay. Building a client never deploys it.

| Area | Rust implementation | Other code still in use |
| --- | --- | --- |
| Service | `crates/serotine-core`, `serotine-worker` and `serotine-server` implement the relay, storage services and transport | Cloudflare bindings, static asset loader and compatibility endpoints |
| Identity and backup | `client-core/src/keys.rs` coordinates key expansion, proof signing, backup derivation and file-part encryption. `preferences.rs` validates restored routing rules, deletion markers and signed group checkpoints. The v5 worker runs the separate recovery module | Host WebCrypto handles, pinned noble providers, storage and backup file picker |
| Messaging | `packet.rs` and `envelope.rs` implement the public transcripts, key wrapping, validation, authentication and pin checks. `model.rs` applies membership, deletion rules, controls and private-message cutoffs to authenticated records. The inbox and retry action share a check for an undelivered message held for missing peer keys | TypeScript synchronization, queues, account lifecycle and IndexedDB adapters |
| V5 preview | `directory.rs` checks the signed history against stored pins, verifies prekeys and counts independent fresh witnesses. `dispatch.rs`, `roster.rs` and `v5.rs` select recipients, bind the routing data, drive packet encryption, enforce journal matches and advance per-device sessions. `vault.rs` seals local records, hashes checkpoints, recovers interrupted writes and manages prekey batches | Directory HTTP, observer process, OS key storage, IndexedDB transactions, storage locks and recovery worker bootstrap |
| Files and calls | `media.rs` checks attachment descriptions, upload receipts, sizes, file names, previews and chunk context. `signaling.rs` validates call state, room participation and selected ICE routes. `pairing.rs` encodes signed setup codes, checks the peer and expiry, restricts manual discovery to STUN and splits and reassembles bounded, ordered ciphertext frames | File streams, HTTP, WebRTC, media capture and device permissions |
| Avatars and banners | `profile.rs` checks PNG, JPEG, WebP and GIF bytes, removes embedded metadata, limits dimensions and GIF expansion and extracts the first frame | Browser image decoding and resizing, legacy parser on hosts without WebAssembly |
| Communities | `community.rs` and the relay's shared room code check invitations, ownership chains, handoffs and signed state | Community synchronization, moderation and UI |
| Interface | `browser/rust-ui/route.rs` dispatches routes. `ui.rs` creates the welcome state and conversation rows | React lifecycle, other screens, navigation adapters, browser APIs and styles |
| Installed apps | `native/rust-host/policy.rs` is compiled into the renderer for transport checks | Electron, mobile wrappers, OS storage and platform-specific permission checks |
| Hosted assistant | `assistant.rs` checks disclosure grants, effective membership, message eligibility and rate windows. `crates/serotine-hosted` runs the loopback HTTP server, OAuth introspection, tool schemas, owner routes, authorization recheck, polling and browser supervisor | Playwright browser host, owner dashboard, client storage and the separate managed Worker |
| Build | `crates/serotine-build` drives locked compilation, binding generation, asset verification, template substitution, installed client packaging, relay and release checks, the Worker entry point and test selection | Node bootstrap, esbuild and PostCSS plugins, tests and packaging scripts |

The browser part of the hosted bot, legacy endpoints, native shells, remaining TypeScript and JavaScript, and separate experiments still have non-Rust code. A Rust build command still invokes the tools needed for those components.

## Local checks

Install the pinned Rust toolchain and target, wasm-bindgen CLI 0.2.131, Node 24, npm dependencies and Chromium. Run these from the repository root, sequentially. The browser, installed and preview builds share output directories.

```sh
cargo test --locked --workspace
cargo test --locked --manifest-path client-core/Cargo.toml
cargo run --locked -p serotine-build -- test-client
cargo run --locked -p serotine-build -- web
SEROTINE_PROFILE_WASM=1 node --require ./client-core/tests/activate.cjs --test tests/profile-media.test.cjs
cargo build --locked -p serotine-server
npm run test:rust-browser
cargo build --locked -p serotine-hosted
node --test tests/hosted-bot.test.cjs
node scripts/hosted-bot-smoke.cjs
cargo run --locked -p serotine-build -- worker
npm run test:rust-worker
SEROTINE_RELAY_ORIGIN=https://relay.example.com npm run native:build
npm run native:smoke
SEROTINE_V5_PREVIEW=1 cargo run --locked -p serotine-build -- test-client
npm run test:v5-preview
npm run test:v5-preview -- --installed
npm run test:v5-preview -- --migration
npm run test:v5-preview -- --migration --worker
```

The client test command builds fresh Node bindings, exercises the original provider against the Rust module and loads the module in each selected application test process. Use `SEROTINE_CHROMIUM_PATH` to specify a local browser executable. The native smoke test uses a synthetic relay. It does not sign binaries or qualify physical devices.

## Compatibility rules

The browser loader selects the v4 compatibility path only if WebAssembly is absent or compilation is blocked. A loaded module's errors propagate to the caller. The v5 packet path requires the feature-specific bindings. Separate entry points select the message and protected-header domains before parsing incoming data.

Inbox projection receives metadata and returns record indices. The caller uses those indices to attach the original content without serializing attachments or text into the projection. The renderer's host checks are additional checks. The privileged host must continue to validate its caller, relay origin, allowed paths and byte limits.
