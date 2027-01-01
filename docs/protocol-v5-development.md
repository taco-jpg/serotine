# Serotine v5 research and performance foundation

Status: experimental; not a deployable protocol or security claim. No v4 application, runtime, schema or wire behavior is changed by this first increment. The owner may revise these decisions before the protocol is frozen.

## Native Rust experiment

The [nine-family native implementation](../experiments/protocol-v5/rust/README.md) runs separately from the original JavaScript research modules and all production clients. It includes a real two-device example, signed directory snapshots, a one-time prekey, encrypted persistent inbox and outbox, per-direction chains, bounded reordering and an ordered P-521/ML-KEM refresh. The experiment measures 80,392 application bytes for first contact with a three-byte text, and 76 to 800 extra bytes per later binary record. Those measurements apply to this one-device format only. They do not establish Signal parity, an optimal first-contact size or a production migration plan.

## Objective

Retain Serotine's post-quantum identity authentication and adopt independently implemented, specification-led Signal-style session key evolution. Optimize routine messaging by avoiding public-key operations and large repeated key bundles when an authenticated session permits it. Do not trade authentication, forward secrecy or compromise recovery for speed.

## Initial decisions and open choices

- New protocol/identity namespace, strict suite binding and no legacy negotiation or downgrade after an eventual coordinated cutover. Never erase history, retire identities or migrate production automatically in this branch. Plan explicit consent, export, recovery and identity/contact continuity first.
- ML-DSA-87 for new identity authentication, directory enrollment and signed prekeys. Use proof of possession, domain separation, immutable key commitments and explicit rotation/recovery. UID format and the binding of account and device keys must be reviewed before freezing; a self-certifying hash of a canonical identity bundle is a candidate, not a settled format.
- Hybrid asynchronous session setup using ML-KEM-1024 and an independently reviewed classical key agreement. Benchmark X25519 versus P-384; do not quietly replace one or assert that the security profiles are identical. Signal PQXDH revision 3 provides a reference, but adding PQ authentication is a protocol modification, not automatically covered by its security analysis.
- Study Signal Double Ratchet revision 4, SPQR and Triple Ratchet sections directly. Keep independent classical and post-quantum state and a reviewed combiner. Do not substitute a symmetric chain alone for a full ratchet; it cannot recover after compromise without fresh entropy.
- Retain authenticated symmetric encryption. AES-256-GCM is a candidate, subject to reviewed nonce/key uniqueness, crash consistency, atomic state transitions and multi-device separation. Compare the misuse-resistant AEAD recommendations in the Signal specification. Never reuse a message key/nonce with different plaintext.
- Avoid public signatures on ordinary session messages where the authenticated session suffices. Do not remove group membership, admin authority, invitation, identity, or other necessary control-record authentication. Group state and deniability need separate review.
- Defer HQC and SLH-DSA additions until standards, use cases, library availability, costs and composition review justify them. No homemade primitives.
- Do not retain a permanent sender/recipient encapsulation per message merely to support history replay: design independently authorized per-device sessions, encrypted local history and explicit history transfer. An archive readable with a permanent identity key would defeat meaningful forward secrecy for that archive.

## First executable increment

The isolated experiments/protocol-v5/chain-kdf.mjs implements only the published symmetric chain step (HMAC-SHA-256, domain 0x01 for message key and 0x02 for next chain key). The caller is responsible for advancing state and discarding keys. It is deliberately not connected to application code, does not perform encryption, and offers no persistence, replay defense, session establishment or post-compromise security. JavaScript does not guarantee secure memory erasure.

Run: node --test tests/v5-chain-kdf.test.cjs

Tests compare 64 successive steps against an independent Node HMAC implementation, reject invalid inputs and check output ownership. They do not constitute a security audit.

## Measurement before optimization

Run with repository dependencies installed: node --test scripts/measure-v4-envelope.cjs

This opt-in local synthetic benchmark uses the existing v4 envelope and in-memory relay test harness. It warms up then measures median and p95 seal, incoming open, outgoing open and full serialized packet bytes across several message sizes. It reports runtime/CPU details and checks that both copies decrypt. It does not measure network latency, real browser/device performance, group fanout, or end-to-end Rust worker throughput; do not extrapolate from it without measurements. Record baseline results on representative desktop and low-end mobile hardware and repeat with v5. No benchmark results are asserted in this increment.

## Release gates

1. Define threat model, identity/prekey authentication, transcript, suite IDs, replay constraints and algorithm parameters before implementing handshake.
2. Implement and independently test session establishment, classical Double Ratchet, sparse PQ ratchet, combiner and authenticated state machine, following the published specifications and reviewed protocol adaptations.
3. Test skipped/out-of-order messages, duplicate/replayed packets, malicious directory substitutions, concurrent tabs, crashes during state commit, rollback, device linking/removal, bounded storage, corrupted inputs and compromise-recovery properties. Do not release secrets or introduce plaintext fallback.
4. Design group messaging, attachments, signaling, relay authentication, backups and archives separately; require interoperable TypeScript and Rust validation and native/browser compatibility.
5. Compare latency, CPU, peak memory, packet overhead, group fanout and storage costs on realistic workloads. Run full regression suites, fuzz parsers/state machines, and obtain independent cryptographic review before any production cutover.
6. Stage explicit, recoverable migration using synthetic accounts first. No real-account deletion or irreversible retirement without authorization.

References (read the published specs; no libsignal source copied):

- https://signal.org/docs/specifications/doubleratchet/
- https://signal.org/docs/specifications/pqxdh/
- https://csrc.nist.gov/pubs/fips/203/final
- https://csrc.nist.gov/pubs/fips/204/final
