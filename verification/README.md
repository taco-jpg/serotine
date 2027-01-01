# Serotine message safety proofs

This directory is a standalone Lean 4.19.0 project. It has no third-party Lean dependencies. Its scope is the v4 browser envelope, signed relay requests, opt-in v5 witness and journal rules, and the separate **offline** native v5 receive window. The two v5 implementations have different state machines.

## Reproduce

From the repository root, with Lean managed by elan, run

```sh
bash verification/check.sh
```

This builds the proofs with warnings treated as errors. [Audit.lean](Audit.lean) checks transitive theorem dependencies against `propext`, `Quot.sound` and `Classical.choice` and prints the main statements. Generated declarations are included in the audit count.

For an additional comparison with the implementations, use the repository's pinned Rust toolchain, the v5 build prerequisites, Node 22.13 or newer, and the existing browser build dependencies.

```sh
npm ci
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.131 --locked
bash verification/compare.sh
```

[Vectors.lean](tests/Vectors.lean) computes expected results from the proved definitions on each run. The comparison uses disposable keys, local Wasm, in-memory SQLite and temporary copies of the Rust sources so the test harness can observe private session state. There is no production relay traffic.

| Comparison | Inputs | Observations |
| --- | ---: | --- |
| v4 Rust/Wasm | 486 | Return or rejection, including self-chat, changed fields, pins and storage refusal |
| v4 legacy TypeScript | 486 | Same matrix with the legacy inspector selected |
| Relay | 15 | Authorization and the stored expiry for the requested nonce |
| Browser v5 witnesses | 400 | Approval for different signer counts, duplicate or stale receipts and a different directory head |
| Offline native v5 | 145 | Acceptance, epoch, previous count, next index, every skipped index and unchanged serialized state on refusal |

The browser matrix includes a simulated failure of an installed Rust inspector. The legacy run has no Rust inspector, so the same otherwise valid inputs can be accepted there.

## What Lean proves

### v4 delivery and origin

[Envelope.lean](Serotine/Envelope.lean) follows [the Rust inspector](../client-core/src/packet.rs), [the host opener](../lib/pq-envelope.ts) and [peer key pinning](../lib/pq-peer.ts).

[Delivery.lean](Serotine/Delivery.lean) combines origin, plaintext correctness and symbolic confidentiality in `Serotine.V4.delivery`. For an accepted packet it identifies an honest send event with the same envelope and text. This uses the signature premise below and explicit correctness equations for unwrapping, decryption and decoding of honest emissions. If both endpoint keys remain private, the observer also cannot derive that event's symbolic payload.

- `select_iff` characterizes the incoming and outgoing key slots, including the case where sender and receiver coincide and both identity checks apply.
- `release_iff` gives necessary and sufficient conditions for returning text. Both signature checks must succeed on one transcript. The role-bound unwrap, authenticated decryption of that ciphertext with that header, peer pin policy and UTF-8 decoding must succeed as well. `rust_rejection_terminal` rules out retrying a Rust refusal through the legacy path.
- `signed_injective` proves that equal structured signing inputs determine the entire modeled envelope, including the unused key slot. `wraps_distinct` separates the two derivation inputs before hashing. `authentic_envelope` proves membership in an honest sender's emission log if either verifier under the correct bound key accepts only transcripts the sender actually signed. This is an origin guarantee. A legitimate ciphertext may be opened again.
- `pinned_peer` proves that a successful non-self open agrees with an existing peer fingerprint. The model observes the pin when it is checked. It makes no assertion that a later UTF-8 failure undoes an earlier pin write.

[Routing.lean](Serotine/Routing.lean) renders the Rust direction and local-ID guard from the Boolean expressions it evaluates. Lean proves that the rendered text is independent of packet values and that the evaluation agrees with `select` for all devices and headers. The audit compares the literal guard and role fields with the Rust file. The field mapping, rendering and interpretation of Rust operators are trusted. A formatting change can require review.

The input is a decoded packet. The parser, identity binding, key fingerprints, concrete transcript encodings and provider return values are trusted boundaries. The signature premise requires authentic verification keys. In particular, checking a key supplied by an untrusted party alone would not establish the sender's identity.

### v4 confidentiality

[Secrecy.lean](Serotine/Secrecy.lean) models both copies of the same content key. An observer can see every packet, combine and split terms, encapsulate, derive, encrypt, open with known keys, obtain exposed device keys and even learn the separate secrets of every other packet. `confidentiality` proves by induction over arbitrary finite derivations that the target content key, both shared secrets and the private payload remain underivable if neither endpoint key is exposed. `payload_iff` also proves that either legitimate reader key suffices to recover the payload.

This is symbolic secrecy of a fresh private atom. It assumes ideal primitives, fresh independent keys, correct endpoint selection and no other disclosure of the target. Public metadata and lengths are outside the secret. The result gives no computational security level, protection for guessed low-entropy content, forward secrecy or post-compromise recovery.

### Signed relay requests

[Relay.lean](Serotine/Relay.lean) models [authorize](../crates/serotine-core/src/auth.rs) and the [nonce table](../migrations/0002_authenticated_transport.sql). `no_replay` proves that each tuple of public key, nonce and signed timestamp is authorized at most once in an arbitrary trace. Until the signed timestamp plus 60,000 ms inclusive, `live_nonce_blocks` excludes even a different action using that public key and nonce. After that point the original timestamp fails freshness. Reuse with a fresh timestamp after expiration is possible.

The proof assumes nondecreasing sampled times in authorization order, atomic unique insertion, persistent rows, and cleanup restricted to strictly expired rows. It permits partial or skipped cleanup. `clock_arithmetic` checks the relevant signed 64-bit arithmetic for safe-integer times. Separate handlers, stale concurrent timestamps, database rollback and device-level message deduplication are outside the claim.

### Opt-in browser v5

[Witness.lean](Serotine/Witness.lean) models the [receipt verifier](../lib/v5/witness.ts) with the distinct trusted keys required by [the build configuration](../crates/serotine-build/src/config.rs). It counts each configured signer at most once. Two strict majorities of the same list must share a signer. Given sound receipt verification and one consistent head and key binding per trusted signer, account and revision, `directory_agreement` excludes conflicting approved heads or bindings at that revision. Majority intersection alone does not establish witness honesty. Freshness, origin-scoped durable witness state and signature validity are external assumptions.

[Preview.lean](Serotine/Preview.lean) projects [openV5](../lib/v5/packets.ts), [the vault transaction](../lib/v5/vault.ts) and [the Rust transition](../client-core/src/v5.rs) to one receiving installation and one event with a journal ID. Its inputs summarize the browser checks and the provider's result. It distinguishes routing checks on every attempt from the additional authentication and directory checks on a fresh open.

- `at_most_once` bounds **committed ratchet advances for this event** by one while the same journal entry is retained. The application can return the saved text more than once. `cached` requires a matching packet digest and leaves the projected state unchanged.
- `release_origin` links each successful return to a checked and locally committed open with the same digest. `witnessed_origin` proves that when witnesses are configured, that original open required a quorum on the sender's directory. A cached return need not recheck the current roster.
- `anchor_failure` captures the case where the local transaction commits before an anchor acknowledgement fails. The entry persists in the model even though the call returns an error.

This assumes serialized vault access, a durable atomic transaction and an intact journal. A digest match implies identical bytes only under the corresponding cryptographic assumption. The trace starts with an empty slot and ends at [journal release](../lib/messaging.ts), deletion, reset or rollback. The proof excludes unjournaled messages. Provider internals, the SPQR ratchet itself, witness infrastructure and the integrity of storage remain outside this model. The receipt comparison exercises the actual verifier. The journal arguments are model proofs.

### Offline native v5 receive window

[Session.lean](Serotine/Session.lean) models [Session::receive](../experiments/protocol-v5/rust/src/session.rs) and epoch changes from [refresh.rs](../experiments/protocol-v5/rust/src/session/refresh.rs).

- `advance_exact` proves that a same-epoch delivery consumes exactly its index. The other gaps remain available.
- `trace_safety` and `replay_rejected` prove at-most-once acceptance of each epoch/index pair in a single receiving direction over every finite trace, including invalid attempts and both ways of advancing epochs. The skipped indices remain distinct, below the next index, and bounded by 128. Counters stay within the unsigned 32-bit range.
- `failed_auth` proves that failed header, body or fragment checks leave the modeled window unchanged. `size_budget` proves the record limits, including the 178 bytes available for application extensions during refresh.

The projection tracks indices, counters and epoch changes. It abstracts tag verification, key bytes, fragment processing and key agreement. It assumes one continuous session or a valid starting snapshot. Restoring an older snapshot mid-trace, parallel writers, first contact and persistent key erasure require separate arguments.

## Evidence boundary

The universal proofs apply to the Lean definitions. The implementation comparisons are finite regression tests. They cannot establish equivalence of all Rust, TypeScript, WebAssembly or database executions. This work does not certify the whole application, deployed builds, group membership, calls, backups, side channels or the cryptographic libraries themselves.
