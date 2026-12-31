# Lane 2: v4 envelope compatibility provider (experimental)

The first commit, 9376ac0dd708c4a4db2cfe2810d3f9f6f7b2782d, preserves the original 14-file slice byte-for-byte. This increment extends only the isolated crate and host adapter; it does not import anything into the live application, relay, v5 experiment or native host.

## Stable local endpoint contract

For the browser and standalone endpoint lanes, initialize the wasm-bindgen module, then call createV4PacketProvider(wasm, host) from browser/v4-provider.mjs. The returned async seal(message, key, peer) and open(packet, key, peer, direction?) use the existing v4 private CryptoKey. Host operations have the same contract as lib/pq-peer.ts:

- deviceFor(key): locally expand existing independent persisted seeds using the exact noble v4 provider. Return the existing bundle, its fingerprint, private ECDSA signing key and private KEM/ML-DSA material. Do not derive new seeds from an address, expose them to the relay, or substitute a user identity.
- recipientKeys(key, peer): authenticate immutable directory lookup and durably pin its keys before returning the bundle. No missing-key fallback.
- pinKey(owner, peer, id): atomic compare-and-set and durable flush under the existing owner-scoped pin namespace. Reject changed key, corrupt state or storage failure. Missing record means verified absence, not failed I/O.

This boundary does not initiate external requests, mutate identity storage, enroll devices, or provide credentials. The host must own signed enrollment/readback, authoritative account selection, backups and cross-device/transaction safety. For a serverless endpoint the host must provide isolated encrypted storage, immutable first enrollment and an independent ordinary v4 address. No service binding or deployment is supplied. The native side can reuse packet::* directly with the same provider contract, but an independently qualified native hybrid crypto implementation is not supplied.

## Cryptographic division

Rust constructs role-bound HKDF-SHA-512 info, exact associated data, and both-signature transcript using the existing ECMAScript-compatible serializer. On open it rejects noncanonical v4 JSON, wrong suite, malformed lengths, wrong direction, wrong local key ID, invalid sender binding and invalid ECDSA. inspectClassicalPacket is intentionally named: **it is not full authentication and must never authorize plaintext release**.

The adapter uses the already pinned @noble/post-quantum 0.8.0 ml_kem1024_p384 and ml_dsa87 (including exact deterministic seed expansion via existing host), platform WebCrypto HKDF-SHA-512/AES-256-KW/AES-256-GCM/ECDSA, the same separate recipient/sender wraps and both signatures. It checks ML-DSA before decapsulation, authenticates GCM, checks UTF-8, commits the authenticated pin before returning plaintext. It does not send any secrets through Rust/WASM. No alternative crypto, custom primitive, downgrade, or new wire encoding. This is a Rust public framing core + existing crypto providers, not an all-Rust PQ port. Provider replacement requires exact hybrid seed expansion and bidirectional independent vectors, review and target resource measurements; do not infer a free-tier serverless CPU budget.

## Qualification

Dedicated workflow .github/workflows/client-compat.yml compiles native and actual wasm-bindgen module, executes synthetic native-to-WebCrypto proof vectors, original TypeScript-to-WASM proofs and fingerprints, original-provider-to-adapter and adapter-to-original full v4 packets, both role-specific transcripts against WebCrypto, self-chat, actual isolated in-memory HTTP enrollment and immutable competing-seed rejection, encrypted identity backup restore and linked outgoing history, no-PQ downgrade, tampering including PQ-only signature changes, pin mismatch, and original PQ regression tests. The test route is the repository's existing local SQLite-backed harness; no production service or real user data.

Remaining gates: separate reviewed Cargo lock, independently tested native provider/secure transactional storage, real browser/mobile/desktop and Worker resource measurements, full backup/history/deletion-marker integration, independent protocol/security review and live migration rehearsal. This PR must remain unmerged until qualified. No deployment or live path switch.
