# Rust client compatibility slice (v4, experimental)

Base inspected: `d8e684678c5968c474cc472d87331afe3c8dbc36`. This independent crate is not in the root workspace or any production import/build path. It does not activate v5, change the relay, replace React, publish keys, read any real data, or modify an identity. A separate lockfile must be generated and reviewed before integration; the current root dependency versions are intentionally reused (including the worker's exact wasm-bindgen version), not silently replaced. No new cryptographic algorithm is introduced.

## Scope and design

- `src/lib.rs`: reuse `serotine-core`'s already-shared ECMAScript-compatible wire serialization, P-256 verification and v4 binding checks. SHA-512 fingerprint excludes the randomized binding signature. Readback checks require the locally derived fingerprint and the authenticated directory bundle; storage absence is distinct from failure. Read-only restore planner selects the backup seed or same-owner saved seed, refusing replacement of a pinned identity. Candidate key material **must** still be expanded by the original v4 provider and checked against the durable pin before any mutation.
- `src/native.rs`: RustCrypto P-256/SHA-256 request proof, exactly 64-byte IEEE P1363 signature encoded as lowercase hex, UUID v4, original 130-character uncompressed SEC1 address. A mismatched signing key is rejected before signing. Native host supplies a validated key; this is not a private-key import or persistence implementation.
- `src/wasm.rs`, `browser/adapter.mjs`: public-only Rust/WASM interface; WebCrypto signs with the existing ECDSA key. Compare exact serialized text before signing, then check proof in Rust. The adapter returns the payload snapshot that must be sent with the proof. The existing TypeScript/v4 provider retains secret JWK and PQ seed operations. No JSON containing private keys is to be passed into the generic request-signing API. Never treat verified request signatures as operation authorization; the relay still consumes nonces and enforces authorization. Input must be valid JSON supported by the existing relay serializer; reject incompatible strings instead of normalizing them.
- Legacy history: owner-scoped `serotine-messages:<address>` IndexedDB version 1, `messages` store, composite key `[peerPubKey, senderPubKey, id]`; read one row without creating a database or upgrading its schema. Native storage reader contract uses the same owner and composite key. No shared legacy database migration, write, deletion or history display logic. The host must select its active authenticated owner and enforce deletion markers/preferences. Raw rows must not bypass the live history projection.

## v4 compatibility constraints (from current source)

| Surface | Preserve |
| --- | --- |
| Address / identity | `serotine_identity_v2`, identity version 2, original P-256 public point, JWK `serotinePQ` canonical base64 of two independent 32-byte seeds. Do not derive seeds from EC scalar. |
| Auth | `JSON.stringify(["serotine:request:v2", action, publicKey, timestamp, nonce, data])`; P-256 ECDSA SHA-256, raw hex signature, UUID v4, ±60 s window; relay owns nonce/replay and retired identity checks. |
| Directory | Exactly `address`, `kem` (1665 bytes), `verification` (2592), `binding` (64), canonical padded base64. Binding text is `[SUITE,"address binding",address,kem,verification]`; SHA-512 over same text. `keys:publish`/`keys:read` authenticated. First accepted key binding is immutable; no silent downgrade or replacement. |
| v4 envelope (not ported) | Existing noble `ml_kem1024_p384` and `ml_dsa87`, HKDF-SHA-512, AES-256-KW, AES-256-GCM 12-byte IV/128-bit tag; separate sender/recipient 1665-byte encapsulations and 40-byte wraps, both signatures (64-byte ECDSA and 4627-byte ML-DSA), strict canonical JSON, exact AAD and direction checks. Do not substitute standalone ML-KEM or change seed expansion. |
| Identity backup (not ported) | `serotine-backup` v2; PBKDF2-SHA-256 600000 iterations, 16-byte salt, AES-256-GCM 12-byte IV, existing JSON identity; legacy raw JWK support. |
| Full backup (not ported) | `serotine-full-backup` v1, same PBKDF2/AES-GCM with AAD `serotine-full-backup:v1:PBKDF2-SHA256-600000:AES-256-GCM`; `serotine-full-snapshot` v1. Validate whole snapshot, merge history/deletion markers, retain archives and activate identity last. |
| Durability | Keep existing cross-tab identity lock and snapshot check; persist new seed and native flush before enrollment; self-pin only after server acceptance; repeat readback on requested confirmation. Existing `serotine_pq_pin:<owner>:<peer>` pin namespace. No storage errors treated as absence. |

## Verification

From repository root (no network or live relay requests by tests):

```sh
node --test client-core/tests/vector.test.mjs
cargo test --manifest-path client-core/Cargo.toml
set -o pipefail
cargo run --quiet --manifest-path client-core/Cargo.toml --example native_vector | node client-core/tests/verify-native.mjs
cargo build --manifest-path client-core/Cargo.toml --target wasm32-unknown-unknown --release
wasm-bindgen --target nodejs --out-dir client-core/pkg client-core/target/wasm32-unknown-unknown/release/serotine_client_compat.wasm
# With repository's existing npm dependencies (including noble, esbuild, fake-indexeddb):
node --test client-core/tests/wasm-interop.test.mjs
```

The committed vector is a synthetic fixed P-256 address and real WebCrypto signatures over known wire strings. Its dummy PQ public byte arrays test **only** binding encoding, not KEM or ML-DSA validity. The WASM integration test instead derives real synthetic v4 bundles through the unmodified original TypeScript/noble provider, checks TS↔Rust signed requests and linked encrypted identity-backup/legacy-seed restore, and tests owner-isolated IndexedDB access using fake-indexeddb. Real browser and native storage tests remain separate gates. The Rust-to-Node example is a real cross-language test when executed, not a claimed pass.

Observed in authoring environment: Node v22.16.0, 3/3 tests passed in `vector.test.mjs`; the adapter test uses a boundary stub, not a built WASM module. Cargo/rustc, npm dependencies, and external DNS were unavailable. Rust compilation, WASM generation, actual cross-language execution, real PQ migration test, actual IndexedDB test, and repository CI **not run**. No claim of audit or production readiness.

## Remaining gates before adoption

1. Compile, format, lock and review the crate; run tests in both directions, real browser and native targets, and inspect WASM size and CPU cost. Extract the shared wire functions into a smaller common crate later if appropriate; do not duplicate the serializer in this slice.
2. Qualify maintained crypto provider(s) against original noble hybrid seed/keygen/encapsulation and ML-DSA exact encodings; bidirectional full v4 packet vectors, malformed input, role and replay tests. Keep both signatures and wraps, no fallback. Existing TS provider remains authoritative until qualified.
3. Implement and test transactional host storage adapters, durable compare-and-set pin/identity locks, JWK import, backup password encryption and full history merge; concurrent-tab/link/restore/crash recovery and deletion-marker tests. The read-only planner is not permission to write or publish a fresh key without successful immutable enrollment. Native storage and keychain selection remain host integration work.
4. Run existing `tests/post-quantum.test.cjs`, root Rust tests, browser/device regression and performance qualification. No release, deploy, migration or live replacement until independent review.
