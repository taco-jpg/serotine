# Post-quantum messaging in Serotine

Version 4 protects new message content, including group and community copies, attachment keys, direct data-channel frames and call signaling. It changes the wire format. Two upgraded clients need the authenticated public-key directory to start a conversation.

## Upgrade an existing installation

1. Sync pending messages and files on **every device** under the previous release. Save a full encrypted backup before the rollout. Version 4 can still read saved history. It rejects older encrypted packets, including undelivered ones in the relay.
2. Apply `migrations/0009_post_quantum_keys.sql` to the relay after the existing migrations. Roll out the updated server and clients together. Do a staged rehearsal with test identities first. A client-only rollback cannot read version 4 traffic.
3. Open **one device per address** and let it connect. It keeps the original address and saves new, independent key material before enrollment. The first successful registration fixes both public keys for this address.
4. On that device, save a **new encrypted backup** under **Backups and linked devices**. Restore it on other devices before using them. A device that enrolled different keys first must supply the backup. An older backup alone cannot recover the new secrets. Losing every copy requires a new address.
5. Have each contact open the updated app. Retry any held sends once the contact has enrolled. A missing or changed key blocks sending to that contact. There is no switch back to classical encryption.

## Verify a contact

Open **Backups and linked devices → Security**. Enter the contact's full address and select **Show contact fingerprint**. Compare all 16 groups with the other person's own fingerprint in person or through an independently trusted channel. Repeat in the other direction. If they differ, stop and check the identities before sharing anything sensitive.

A first lookup authenticates the public keys against the existing P-256 address. The device pins their SHA-512 fingerprint on first use. This protects later sessions against a changed directory entry. A new browser, restored device or cleared local store needs a fresh comparison. An address QR code alone does not authenticate the post-quantum keys. The server cannot silently replace an enrolled key through the registration API.

## Wire format

- Two independent random 32-byte seeds produce the hybrid encryption key pair and the signature key pair. Only the private identity and its backups contain the seeds. The relay stores the address, hybrid public key, verification key and an ECDSA binding over the suite and all three identifiers.
- The client uses the `ml_kem1024_p384` hybrid from `@noble/post-quantum` with ML-KEM-1024 and P-384. Each packet has a fresh AES-256-GCM content key, a random 96-bit nonce and a 128-bit authentication tag. The recipient and sender each get a separate hybrid encapsulation. The sender copy lets linked devices recover outgoing messages.
- HKDF-SHA-512 derives an AES-256-KW key for each encapsulation. The derivation binds the role, suite, version, addresses, key fingerprints, nonce and encapsulation. AES-GCM authenticates that context, the sender binding and both wrapped-key slots.
- Both ML-DSA-87 and ECDSA P-256 sign the associated data and ciphertext. The receiving client checks the expected direction, address binding, key identifiers and both signatures before unwrapping. The inner event protocol continues to check event IDs, authors, recipients, membership and replay rules.
- Remote files keep their existing chunk encryption. The file key travels inside a version 4 message. Larger packets use more bandwidth and retained relay bytes. The legacy inline file limit for a 20-member group is now 10 MiB. The remote file limit is unchanged.

## Security limits

This is a new application protocol built from established primitives. It has not received an independent security audit. The original P-256 address still authenticates initial enrollment, relay requests and inner control records. Fingerprint comparison matters for first contact. Addresses, routing, timing and sizes remain visible to the relay.

The hybrid key pairs are long-lived. There is no ratchet or forward secrecy. A leaked device key or decrypted backup can expose recorded messages involving that identity. The upgrade cannot protect previously captured traffic, a compromised endpoint or a malicious application build. WebRTC audio and video still use the browser's media encryption. Local storage and password-based backup encryption have separate security properties.

## Verification

Run `node --test tests/post-quantum.test.cjs` for independent clients, enrollment, restoration and tampering checks against the HTTP route and SQLite. Run `npm test`, `npm run typecheck`, `npm run build` and `npm run deploy:check` before deployment. The last command performs a dry run only.

Standards and implementation references include [FIPS 203](https://doi.org/10.6028/NIST.FIPS.203), [FIPS 204](https://doi.org/10.6028/NIST.FIPS.204), [NIST SP 800-227](https://doi.org/10.6028/NIST.SP.800-227) and [noble-post-quantum](https://github.com/paulmillr/noble-post-quantum). The application makes no claim of FIPS validation.
