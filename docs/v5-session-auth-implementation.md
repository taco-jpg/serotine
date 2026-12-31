# Experimental v5 session and identity implementation

Status: isolated research modules, not a live protocol, not a completed Triple Ratchet, and not approved for deployment. Extends the merged v5 foundation and IETF/CFRG profile. No production data, auth endpoints, schema, wire formats, or current identities are modified.

## Implemented in this increment

- A duplex in-memory symmetric chain using the existing HMAC chain-step, HKDF-SHA-512 directional derivation, AES-256-GCM, and a compact binary header. The 53-byte authenticated header and 16-byte tag add 69 bytes before transport framing. No repeated public keys, encapsulations or signatures in this isolated steady-state path.
- Strict session/direction/counter binding, bounded 128-key skipped-message cache, rejection of replay, serialized in-process send/receive, and receive state committed only after authentication. Key cleanup is best effort; JavaScript cannot guarantee erasure. No exportable session snapshot or persisted state.
- Experimental self-certifying SHA-512 UID based on a canonical ML-DSA-87 and SLH-DSA-SHA2-256s root bundle; independent ML-DSA device keys; dual-root signatures on device certificates with expiration and epoch; signed requests bind UID, device, epoch, action, timestamp, nonce and payload hash. Uses the existing pinned noble package, not handwritten primitives. Request verification is not authorization; it assumes a trusted verified certificate and requires authoritative revocation/epoch enforcement and atomic nonce consumption at the eventual server.

## Tests and limits

Node 22.16.0: node --test tests/v5-session-chain.test.cjs, four tests passed in isolation. Initial tests revealed Node Buffer.slice aliasing on caller-provided secret material; fixed using Uint8Array.from before rerunning. The PQ identity module and test passed syntax checks only. npm registry DNS was unavailable; the pinned noble dependency could not be installed here, so node --test tests/v5-pq-identity.test.cjs has not passed locally. Do not interpret a syntax check as cryptographic verification. Both modules require review; the identity certificate and wire encodings remain experimental. No full repository, browser, Rust or live tests were run.

## Outstanding mandatory integration gates

| Area | Remaining work |
| --- | --- |
| Identity and relay | Qualify both PQ signature providers, proof-of-possession enrollment, root recovery, revocation, atomic nonce consumption, key rotation and Rust interoperability. Bind trusted certificate verification to every endpoint and enforce operation-specific authorization. |
| Session setup | Implement reviewed asynchronous authenticated hybrid setup and one-time prekeys with atomic consumption. Match exact hybrid specification and vectors; no bespoke KEM combiner. |
| Ratchet | Implement and independently review classical Double Ratchet, SPQR and their combiner; fresh entropy for recovery after compromise. Current symmetric component alone provides no post-compromise recovery and requires a fresh independently authenticated session root. |
| Persistence | Crash-atomic durable state, outbox and replay commits; cross-tab/device coordination; bounded state recovery; never recreate a sender with an old root. |
| Group/device model | Per-device sessions, membership/epoch changes, removals, authenticated administration, history export and explicit device linking. |
| Metadata | Key transparency, encrypted-header research, routing and traffic-analysis threat model. |
| Algorithms | Complete AES-GCM-SIV and Argon2id provider qualification, hybrid and alternative-curve benchmarks, review draft HQC/P521 providers. Do not negotiate weaker suites or stack redundant algorithms. |
| Migration | New identities, backups, contacts and retained history; opt-in verified migration and coordinated legacy retirement without silently erasing data. |
| Release | Threat model and formal verification, adversarial tests/fuzzing, audited implementation, reproducible signed clients, device/relay benchmarks and migration rehearsal. |

Do not integrate the experiments into the live messaging path before these gates are addressed. A symmetric chain cannot stand in for a Triple Ratchet; independent public-key ratchets and authenticated setup are essential.
