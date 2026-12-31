# Experimental v5 DH ratchet and transactional state

Status: isolated research increment. No production behavior, production database, relay authentication, existing identity, or wire format changed. These modules must not be connected to live messaging as-is.

## Implemented

- P-384 classical Double Ratchet variant, following the state transition structure of Signal's Double Ratchet specification section 3, with HKDF-SHA-512 root derivation, the existing HMAC-SHA-256 chain step and AES-256-GCM. This deliberately retains P-384 for evaluation, not the Signal wire format. Fresh DH keys are generated on receiving a new ratchet epoch; steady bursts use symmetric operations.
- Transactional in-memory trial state on receive, authenticated headers, bounded skipped-message keys, retired public-key replay fences, and serialized operations. A 154-byte header plus 16-byte authentication tag adds 170 bytes before transport and future PQ ratchet framing. The previous 69-byte symmetric-only experiment is not a complete ratchet and is not a fair final v5 overhead estimate.
- SQLite reference substrate for verified device registration, epoch checks, permanent per-device revocation, atomic nonce consumption, single-use public prekey claims, and transactionally coupled session-version updates with outbox/inbound records. Acknowledged outbound IDs retain tombstones; retries must send the same stored packet, not recreate an old ratchet key.

## Verification

Executed on Node 22.16.0 using built-in WebCrypto and node:sqlite:

    node --test tests/v5-dh-ratchet.test.cjs tests/v5-atomic-store.test.cjs

Five of five tests passed. Coverage: bidirectional DH refresh, reordered delivery across epochs, corrupted packet rollback, duplicate rejection, bounded skip windows, distinct sessions, duplicate prekey claims across SQLite connections, restart persistence, epoch rotation, device revocation, stale writer rejection, and atomic rollback on duplicate records. These are functional tests, not a security proof, crash/power-loss simulation, or concurrent process stress test.

## Integration blockers and design boundaries

- The classical variant requires a fresh shared root, session ID and authenticated responder ratchet public key from a separately reviewed hybrid handshake. It cannot replace PQXDH, SPQR, or the Triple Ratchet. No formal or independent review; P-384 and AES-GCM are experimental selections rather than claims of Signal interoperability.
- The SQLite API accepts already verified, operation-authorized inputs, not raw remote requests. The eventual Rust/D1 relay must bind every proof to the exact operation, enforce contact authorization and resource limits, verify signatures and certificates, and perform transactional effects. No public or private prekey authentication, KEM decapsulation, or recipient-side one-time private prekey deletion implemented here. The synthetic prekey test bytes are not cryptographic key bundles.
- The local session store accepts opaque, externally encrypted snapshots. It is not yet coupled to the DH ratchet and does not implement snapshot encryption, browser IndexedDB, secure vaults or rollback protection against restored database files. Keep local session records and relay prekeys in different stores in production. Complete bounded retention and tombstone handling before deployment.
- The pinned noble post-quantum provider remains unavailable locally; do not substitute classical-only setup or a homemade KEM combiner. PQ identity tests, authenticated hybrid establishment, SPQR/Triple Ratchet, PQ root recovery, key transparency, headers, groups, linked devices, protected backups, legacy migration, and independently reviewed release qualification remain open. Existing v4 functionality is unaffected.

References: https://signal.org/docs/specifications/doubleratchet/ and https://signal.org/docs/specifications/pqxdh/.
