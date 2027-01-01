# Regular Serotine: Rust runtime

This implementation targets `taco-jpg/serotine`, the consumer messenger. It does not change the separate private research-agent workspace.

## What runs where

`serotine-core` contains the regular messenger's server behavior: signed request verification, replay protection, permanent identity retirement, public key enrollment, opaque encrypted messages and event history, group invitation admission, conversation retention, staged encrypted files, receipts and cleanup, call/room arbitration, direct signaling, WebSocket sessions, and the optional summary gateway.

`serotine-server` is an Axum executable with SQLite and a private filesystem object store. `serotine-worker` compiles the same application services to WebAssembly and adapts Cloudflare D1, R2, Durable Objects, Workers AI, and scheduled events. Generated JavaScript only connects the Worker ABI to Wasm.

The browser remains the existing React/TypeScript client. The new static build retains its encryption libraries, private keys, IndexedDB schema, local preferences, backup handling, WebRTC media, accessibility controls, and visual components. `browser/` supplies the routing and bootstrap that Next.js previously supplied. A complete Rust/Wasm browser UI would be a separate migration; this change does not represent that work as completed.

## Local development

The pinned toolchain is Rust 1.101.0. The browser build uses the existing npm lockfile and Node.js >=22.13.

```sh
npm ci
npm run build:client
cargo run --locked -p serotine-server
```

The defaults are `127.0.0.1:3000`, `.serotine/serotine.sqlite3`, `.serotine/objects`, and `dist/client`. SQLite initialization is additive. Starting locally does not access production Cloudflare data.

```sh
cargo run --locked -p serotine-server -- \
  --listen 127.0.0.1:3000 \
  --database /path/to/private/serotine.sqlite3 \
  --objects /path/to/private/objects \
  --assets dist/client \
  --public-origin https://chat.example.org
```

Use the public-origin option behind a reverse proxy. It supplies the exact origin for same-origin requests and WebSocket upgrades; the server does not infer trust from arbitrary forwarding headers. Keep SQLite and object directories private. The executable also accepts the corresponding `SEROTINE_LISTEN`, `SEROTINE_DATABASE`, `SEROTINE_OBJECTS`, `SEROTINE_ASSETS`, and `SEROTINE_PUBLIC_ORIGIN` environment variables.

Build a standalone native executable with `npm run build:native`. Node is needed when building the browser bundle, not when serving it.

## Cloudflare build

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.131 --locked
npm run build
npm run deploy:check
```

Cloudflare Workers Builds has no Rust. There, `scripts/rust-tools.mjs` installs the toolchain from `rust-toolchain.toml` and a prebuilt wasm-bindgen, both pinned and checked by SHA-256. When you update wasm-bindgen in `Cargo.lock`, update its version and checksum in that file too; `tests/cloudflare-build.test.cjs` fails if they differ.

`dist/worker/index.js` is the generated ABI entry. `dist/worker/serotine_worker_bg.wasm` contains the Rust application. `dist/client` contains browser assets. `wrangler.rust.toml` binds both to the same Worker. Production uses Worker-first routing with `dist/client`. The isolated asset-first experiment was rejected by actual missing-asset parity; see [local resource and parity gates](rust-migration-release-gates.md).

The release profile intentionally retains Wasm custom sections required by wasm-bindgen. A native-only strip setting must not be applied to the Wasm build.

## Existing deployment and data

The Rust configuration retains the existing Worker name, D1 database ID, R2 bucket, Durable Object class names, Durable Object instance names (`relay-realtime-v1` and `calls-v1`), and migration tags. It does not rename tables or rewrite client addresses, encrypted envelopes, file capabilities, synchronization sequence numbers, or backup formats.

The existing v2 storage split remains: durable delivery/history/retirement/file/retention/group metadata in D1; transient nonces, presence, call state and signaling in Durable Object SQLite; encrypted payloads and file chunks in R2. Batches spanning both stores are rejected except additive schema bootstrap. Retirement commits to D1 before its local realtime checkpoint, and retries repair interrupted propagation.

The realtime Durable Object retains `_RelayImport` progress. If an installation still needs the older D1-to-DO transition, it fences old D1 writers before copying rows and preserves source sequence values. Migration pages commit transactionally and resume after interruption. Existing R2 lifecycle rules must remain in place, including the legacy payload expiry rules; they are not replaced by the Rust code.

The deployment command is:

```sh
npm run deploy
```

It builds the client and Rust Worker, then deploys `wrangler.rust.toml`. A pull request alone does not switch production, but where Workers Builds is connected, a successful build of `main` does. Validate the Worker locally and review the diff before using that command on the live service. Rollback uses the previous Worker version with storage v2 still enabled; do not restore storage v1 after the established D1 writer fences have been installed.

## Optional services

`NEXT_PUBLIC_GIPHY_API_KEY` remains public app configuration. Managed calling uses `CALL_STUN_URLS`, `CALL_TURN_KEY_ID`, and the private `CALL_TURN_API_TOKEN`. The permanent TURN token stays server-side; adapters fetch only expiring ICE credentials from the fixed Cloudflare endpoint with a bounded response and timeout.

Cloudflare AI summaries remain disabled by default. Enable `SUMMARY_AI_ENABLED=true` and the `AI` binding to use the existing consent-based summary flow. The native executable reports that summaries are unavailable because it has no Workers AI binding. It does not send text to an alternative provider.

## Verification

```sh
cargo fmt --all -- --check
cargo clippy --workspace --all-targets --locked -- -D warnings
cargo clippy -p serotine-worker --target wasm32-unknown-unknown --locked -- -D warnings
cargo test --workspace --locked
npm test
npm run typecheck
npm run typecheck:client
npm run build
npm run deploy:check
npm run test:rust-worker
SEROTINE_TEST_URL=http://127.0.0.1:3000 npm run test:rust-browser
```

Core and native tests use real SQLite, signed requests, independent Node WebCrypto fixtures, file bytes, concurrent immutable object insertion, and restart persistence. Browser tests run the preserved UI against the Rust HTTP service. Cloudflare runtime validation additionally exercises the compiled Wasm with D1, R2 and Durable Objects. None of these checks constitute an independent security audit or a production latency benchmark.

The Worker smoke script starts Wrangler with `--local`, a loopback listener, and a new temporary persistence directory. It checks signed request handling, encrypted object hydration, file transfers, WebSocket notification and authentication behavior, scheduled cleanup, and retirement persistence across a restart. It does not access the production database or bucket. `SEROTINE_RUST_WORKER_PORT` overrides its local port when needed.
