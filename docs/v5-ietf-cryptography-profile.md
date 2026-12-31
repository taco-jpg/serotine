# V5 IETF/CFRG cryptographic qualification profile

Status: research, not production. Owner requested coverage of every algorithm in the IETF/CFRG shortlist. This document refines the algorithm-selection portion of protocol-v5-development.md; it does not freeze a wire format, claim IETF endorsement of Serotine, or authorize production changes. All items are in scope, not all are suitable to run simultaneously. No automatic fallback or weaker negotiated suite is permitted.

| Primitive / suite | Source and status | Intended role / gate |
| --- | --- | --- |
| ML-KEM-1024 | RFC 9935, X.509 algorithm identifiers; underlying primitive FIPS 203 | PQ setup and ratchet evaluation; existing noble provider; test vectors |
| MLKEM1024-P384 | draft-irtf-cfrg-concrete-hybrid-kems-04, work in progress | Baseline hybrid session setup; check pinned provider against exact draft vectors |
| P-521 | RFC 9180, CFRG informational | Classical high-margin candidate; native smoke passes, HPKE interoperability still untested |
| X448 | RFC 7748, CFRG informational | Independent performance comparison of classical curves; native smoke passes; not an extra simultaneous leg |
| P-384 | RFC 9180, CFRG informational | Baseline classical component; native smoke passes |
| X25519 | RFC 7748, CFRG informational | Signal reference/performance comparison; native smoke passes |
| AES-256-GCM | RFC 5116, Standards Track | Fast authenticated data/attachments with strict key/nonce lifecycle; native smoke passes |
| AES-256-GCM-SIV | RFC 8452, CFRG informational | Misuse-resistant AEAD candidate for crash-sensitive state/backup or message protection; known-answer probe pending reviewed provider |
| ML-DSA-87 | RFC 9881, X.509 identifiers; underlying primitive FIPS 204 | Device authentication and signed prekeys; existing noble provider; qualification pending |
| SLH-DSA-SHA2-256s | RFC 9814, CMS profile; underlying primitive FIPS 205 | Independent hash-based root certification and infrequent recovery/key changes; qualification pending |
| SHA-512 | RFC 6234, informational | Domain-separated UID commitment and hashes; native smoke passes |
| HKDF-SHA-512 | RFC 5869, informational | Session/context key schedule; native smoke passes; do not change standardized hybrid combiner internals |
| Argon2id | RFC 9106, CFRG informational | Password-protected backup/recovery only; device-calibrated parameters, resource limits, WASM/native provider evaluation |
| HQC-5 (formerly HQC-256) | draft-reddy-hpke-hqc-01, work in progress | Independent code-based KEM research; no reviewed version-matched provider yet |
| MLKEM1024-P521 | draft-vos-cfrg-mlkem1024-p521-00, work in progress | Evaluate draft hybrid with its specified combiner and vectors; not a production replacement yet |

The RFCs do not declare all these algorithms to be the strongest or mandate using them together. RFC 9935, 9881 and 9814 specify integration/identifiers, not the complete underlying cryptographic primitive. The RFC 9958 engineering guide is informational. P-521 and X448 are not post-quantum resistant; stacking curves does not diversify quantum assumptions. A draft hybrid cannot be synthesized by concatenating two raw secrets. Follow the exact combiner and transcript binding in the applicable specification.

## Execution model

Adopt a single reviewed suite for each operation, not simultaneous alternative ciphers or curves. Perform public-key operations at session setup/ratchet refresh and on necessary control records, not every routine message. Use SLH-DSA for infrequent root certification; Argon2id for password-based backups, never the message hot path. A separate HQC hybrid track requires standardization maturity, independent cryptanalysis, reviewed implementation, interoperability and composition analysis. No automatic downgrade, fallback or unauthenticated directory changes. Preserve per-device authorization and forward-secrecy semantics. No live migration, deployment, secret collection or removal of existing protocols in this change.

## Reproducible qualification

- node --test tests/v5-ietf-native.test.cjs : native primitive round trips, cross-API digest/KDF checks, AEAD tamper rejection. Executed in isolation on Node 22.16.0, 1/1 test and seven primitive checks passed. Not a browser, Rust, protocol or independent security audit.
- node scripts/measure-v5-ietf.mjs : opt-in synthetic native and noble probes; reports unavailable providers explicitly, exits 2 if coverage incomplete. Install dependencies according to the repository lockfile; direct approved pins for additional providers are a separate reviewed change. No automatic package installation or downloads. Full noble/provider run not executed in this environment. Single-sample timings are not comparable latency benchmarks.
- Pending: standard test vectors and independent implementations for all primitives, exact hybrid draft revision compatibility, malformed-input and side-channel review, browser/worker/native performance, end-to-end ratchet and storage tests, migration/recovery rehearsal, independent protocol review.

## References

- https://datatracker.ietf.org/doc/html/rfc9935
- https://datatracker.ietf.org/doc/html/draft-irtf-cfrg-concrete-hybrid-kems-04
- https://datatracker.ietf.org/doc/html/rfc9180
- https://datatracker.ietf.org/doc/html/rfc7748
- https://datatracker.ietf.org/doc/html/rfc5116
- https://datatracker.ietf.org/doc/html/rfc8452
- https://datatracker.ietf.org/doc/html/rfc9881
- https://datatracker.ietf.org/doc/html/rfc9814
- https://datatracker.ietf.org/doc/html/rfc6234
- https://datatracker.ietf.org/doc/html/rfc5869
- https://datatracker.ietf.org/doc/html/rfc9106
- https://datatracker.ietf.org/doc/html/draft-reddy-hpke-hqc-01
- https://datatracker.ietf.org/doc/html/draft-vos-cfrg-mlkem1024-p521-00
- https://datatracker.ietf.org/doc/html/rfc9958
