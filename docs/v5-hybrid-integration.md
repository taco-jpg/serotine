# V5 hybrid session integration, backups and transparency proofs

Research only. Builds on PR #109; no live messaging route, account migration, deployed server or production database is changed. The authenticated KEM handshake is an experimental Serotine-specific construction, not PQXDH, Signal wire compatibility, a finished Triple Ratchet, or an independently reviewed protocol.

## Implemented and verified locally

- `hybrid-handshake.mjs`: signed, expiring one-use hybrid public prekeys; expected account/device/epoch binding; ML-DSA-87 signatures on both prekey and initiation transcript; domain-separated HKDF-SHA-512 session root and directional confirmation keys; mutual key confirmation; serialized recipient consumption; invalid ciphertext/signature/confirmation rejection. The test fixture uses an explicit trusted-device map. The trust resolver must eventually validate current certified device keys, revocation, authorization and transparency. The private prekey is consumed only in memory, so a durable atomic accept/session/response transaction and idempotent retransmission remain mandatory. Both sides require a fresh authenticated session and must never restore a used prekey. No classical-only fallback.
- `noble-handshake-provider.mjs`: adapter for the existing pinned browser dependency. The default test uses it. Local tests used the opt-in independent OpenSSL 3.5 provider, which generates independent ML-KEM-1024 and P-384 keys and implements the named draft CG/C2PRI combiner using SHA3-256. This is a random-key round trip, not deterministic draft vector or cross-provider conformance. Test keys only; temporary files removed but no promise of secure erasure.
- `protected-backup.mjs`: versioned, bounded encrypted backup envelope using Argon2id (64 MiB, three passes, four lanes, 32-byte key; RFC 9106 second recommended profile) and AES-256-GCM-SIV (RFC 8452). Random salt and nonce; authenticated context, strict format, password and tamper rejection. The plaintext is caller-provided; real backup contents, account binding, history semantics, secure vault and mobile resource qualification remain open. The separate browser adapter requires direct qualified dependency pins before app use.
- `transparency-proof.mjs`: SHA-256 Merkle inclusion and append-only consistency proof verifier following RFC 9162 section 2.1. Verifies supplied commitments against supplied roots; does NOT prove the latest account mapping, authenticate a tree head, prevent split views by itself, or constitute a full key-transparency service. Signed checkpoints, independent witnesses/monitoring, versioned directory proofs and persistent trust anchors remain required.

## Actual test evidence

Local Node 22.16.0 / OpenSSL 3.5.5 / Python cryptography 46.0.4; no real identities or production access.

```
SEROTINE_TEST_NATIVE=1 node --test tests/v5-hybrid-handshake.test.cjs tests/v5-transparency-proof.test.cjs tests/v5-dh-ratchet.test.cjs tests/v5-atomic-store.test.cjs
node --test tests/v5-protected-backup.python.cjs
```

First command: 11/11 passed (six new and five existing). Includes confirmed hybrid root, two-sided DH ratchet session, bidirectional refresh, tampering, epoch mismatch, expiry, concurrent one-use acceptance, Merkle proofs for every position and prefix through 32 entries, stale writer and transactional store regression tests. Second command: 2/2 passed, including RFC 8452 Appendix C.2 known-answer vector. Total 13/13 across the two runs. Native tests are functional regression checks; not a security proof, side-channel analysis, deterministic hybrid KAT or actual browser/worker interoperability. The browser adapters were syntax-checked only. The pinned package was unavailable in the local runtime (network/DNS), so the default noble-backed test and full repo suites are unrun. No comparative end-to-end latency claim.

## Required before enabling a live v5 path

1. Exact CFRG hybrid vector conformance, noble/independent provider interoperability and reviewed authentication/transcript protocol. In particular, the experimental KEM handshake is not the published PQXDH algorithm and its security claims must not be inferred from PQXDH. Design authenticated initial-message delivery, replay-safe retry, atomic private prekey deletion and server/device revocation checks.
2. Implement Signal SPQR/SCKA (including ML-KEM Braid) and the reviewed Triple Ratchet combination; fresh post-quantum entropy, durable atomic state and skipped-key retention. The current DH ratchet is classical only; this increment does not implement post-quantum post-compromise recovery.
3. Integrate full PQ auth into Rust/D1 relay with rate limits, nonce consumption and authorization, complete secure device/group membership and encrypted local state, header protection, signed independent transparency checkpoints and authenticated latest-state proofs. Backup integration must not reintroduce indefinite recovery of deleted message keys.
4. Qualify AES-GCM-SIV and Argon2id browser providers, all approved hybrid candidates and HQC/P-521 drafts with reviewed implementations; no draft-based production fallback. Finish reproducible signed clients, migrations, legacy retirement without silent data loss, end-to-end benchmarks, formal review and independent security audit.

References: https://signal.org/docs/specifications/pqxdh/ ; https://signal.org/docs/specifications/doubleratchet/ ; https://datatracker.ietf.org/doc/draft-irtf-cfrg-concrete-hybrid-kems/ ; https://datatracker.ietf.org/doc/html/rfc9106 ; https://datatracker.ietf.org/doc/html/rfc8452 ; https://www.rfc-editor.org/rfc/rfc9162.html .
