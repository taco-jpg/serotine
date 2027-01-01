# Native Serotine v5 experiment

This crate runs an offline exchange between two synthetic devices. It implements the nine-family design independently of the earlier JavaScript v5 experiments. The production browser and relay continue to use v4. No account, relay endpoint or migration tool connects them to this code.

**Use synthetic data only.** This is a new composition of cryptographic libraries without independent protocol review. It has no claim of Signal equivalence. Several signature and KEM implementations are experimental. The count of algorithms does not establish a security level.

## Reproduce the exchange

Use the repository Rust toolchain, a C build toolchain, pkg-config and OpenSSL 3 development headers. SQLite builds from the bundled source. From this directory run

```sh
cargo run --locked --release --example louis
cargo test --locked --release -- --include-ignored
cargo clippy --locked --all-targets --release -- -D warnings
```

The example generates disposable keys and delivers the three UTF-8 bytes in `196`. RSA-15360 generation can take several minutes. The default fast test pass omits that one long test. CI runs it explicitly. The full test also signs a fresh directory snapshot after changing each of the five signatures individually, so each signature check is exercised independently of the directory proof.

## The first send

Both users start with registered accounts, an installed directory verification key and no cached peer key. Louis publishes one prekey before going offline. The local example uses a two-record directory with empty leaves elsewhere. A real directory would need a registration policy, consistency proofs, witnesses, revocation handling and a private lookup design.

| Record for one device per account | Bytes |
| --- | ---: |
| Lookup of Louis | 16 |
| Louis's prekey, signed authorization and proof | 62,373 |
| First envelope from Bowen, including the three bytes | 17,164 |
| Lookup of Bowen after opening the envelope | 16 |
| Bowen's compressed identity point and proof | 823 |
| Total | 80,392 |

The test sums real record lengths. For a payload of P bytes this layout uses P + 80,389 logical application bytes. This is one measured format. No lower bound has been established. Registration, retransmissions of identical records, transport headers and physical relay hops are outside this count.

1. The receiver prepares FFDHE8192, compressed P-521, ML-KEM-1024 and HQC-5 prekeys. These occupy 1,024 + 67 + 1,568 + 7,237 bytes. The fixed DH parameters in `src/ffdhe8192.params` are public. Reproduce them with `openssl genpkey -genparam -algorithm DH -pkeyopt group:ffdhe8192`.
2. The issuer signs a domain-separated SHA-512 digest binding the address, random slot, expiration, exchange keys and all five verification keys. Every verifier must pass. The fixed suite uses RSA-PSS-15360 with SHA-512, exponent 65537 and digest-length salt, SLH-DSA-SHA2-256s, standard SQIsign level V, MAYO5 and MQOM3-L5-GF2-shorter-OT. Together the keys take 7,811 bytes and the signatures take 43,886. An existing issuer pin adds an independent check.
3. A membership proof occupies 756 bytes. Each leaf binds a role, address and record. The verifier checks 20 SHA-256 siblings, position, size, checkpoint time, root, and an Ed25519 signature under the installed key. It also enforces a caller-supplied time floor and a five-minute maximum age. Trust in this directory matters. A single signed snapshot cannot detect equivocation.
4. Bowen returns 17,080 bytes of exchange data including the 14,421-byte HQC ciphertext. HKDF-SHA-512 takes length-prefixed secrets and the transcript. An encrypted sender locator and a private 16-byte confirmation bind the text, first record and a separate static-to-prekey P-521 agreement. This reverse authentication remains classical. It differs from the receiver's five-signature authorization.
5. Louis authenticates the outer envelope before looking up the sender, then verifies the sender proof and confirmation before accepting any plaintext. The session root binds the two sides and entire exchange. One slot serves one contact. Repeated first sends for a known peer fail. The only retry is the original stored envelope.

## Later sends

A binary frame carries a one-byte version, 16-byte destination, 12-byte header nonce, 15-byte encrypted header, 16-byte header tag, encrypted extensions and payload, and 16-byte payload tag. Its overhead is **76 + extension length**. The header covers the epoch, index, previous chain length, extension length and kind. Both AEAD operations use AES-256-GCM-SIV. The body uses a zero nonce with a unique per-message key. The header uses a separate direction key with a fresh transmitted nonce. The encrypted header is bound into the body authentication.

Each direction has its own HMAC-SHA-512 chain. A step derives distinct message and next-chain keys. The client retains at most 128 skipped message keys for reordering and retires each on successful use. Invalid tags, replays, a gap beyond that bound, overflow, an oversized extension or a payload over 48,000 bytes cause rejection. Session state advances only after both authentications succeed.

The application can initiate an ordered hybrid refresh after draining outstanding traffic. Each P-521 and ML-KEM-1024 half takes 1,635 bytes. Three ordinary texts carry the offer and three replies carry the answer. The fragment and part number consume 546 of the 724 extension bytes, leaving 178. The old refresh key, new contributions, transcript, epoch and counters bind the next set of directional keys. A lost part requires retransmission of those exact bytes. Order violations pause the exchange. This is an experimental ordered refresh and does not implement Signal's Double Ratchet or SPQR. It offers no verified post-compromise recovery guarantee.

The 800-byte limit covers one binary application record for one established peer. A transport that adds new receipts, encoding, padding, other copies or control records would need to charge them against the same logical limit. There is no allowance for a second automatic setup. This crate has no group, fanout, media, linked-device or cross-installation budget guarantee.

## Durability and trust boundaries

`Device` is the in-memory model. `Mailbox` encrypts local SQLite values under a separate host-provided 32-byte storage key. The caller must manage this key independently of the database. Record type, local owner and record identifier are authenticated. The schema exposes row types, opaque IDs, peer identifiers and approximate sizes. The sample does not hide local metadata.

SQLite immediate transactions serialize writers. An outbound update saves the advanced chain and exact retry bytes together. Inbound processing stores the updated session and inbox item and consumes a first-contact slot in the same transaction. Reopen never creates a missing database. Tests cover a wrong storage key, a failed lookup, a duplicate outbox ID after staging a chain step, old envelopes, skipped keys after reopening and restarts between all six refresh fragments.

A restored copy of the entire database can still roll state back. Secure deletion, secure hardware key storage, a monotonic external checkpoint, retention and garbage collection, reinstall recovery and cross-device continuity remain open. No identity, trust decision or history is imported from v4. No production migration or downgrade path exists here.

## Reference material

- [Signal Double Ratchet specification](https://signal.org/docs/specifications/doubleratchet/) for the comparison and the stronger recovery goals.
- [RFC 7919](https://www.rfc-editor.org/rfc/rfc7919) for the finite-field group, [RFC 5869](https://www.rfc-editor.org/rfc/rfc5869) for HKDF and [RFC 8452](https://www.rfc-editor.org/rfc/rfc8452) for AES-GCM-SIV.
- [FIPS 203](https://csrc.nist.gov/pubs/fips/203/final) and [FIPS 205](https://csrc.nist.gov/pubs/fips/205/final) for ML-KEM and SLH-DSA.
- The crate lockfile fixes the candidate encodings used here. See [HQC](https://docs.rs/oqs-native-hqc/0.16.0/), [SQIsign](https://docs.rs/sqisign-rs/0.7.0/), [MAYO](https://docs.rs/pq-mayo/0.6.0/) and [MQOM](https://docs.rs/quadric-mqom/0.2.1/). Changing a candidate version requires new interoperability tests and a protocol identifier review.
