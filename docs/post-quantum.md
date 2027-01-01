# Post-quantum messaging in Serotine

Version 4 protects new message content, including group and community copies, attachment keys, direct data-channel frames and call signaling. It changes the wire format. Two upgraded clients need the authenticated public-key directory to start a conversation.

## Upgrade an existing installation

1. Sync pending messages and files on **every device** under the previous release. Save a full encrypted backup before the rollout. Version 4 can still read saved history. It rejects older encrypted packets, including undelivered ones in the relay.
2. Apply `migrations/0009_post_quantum_keys.sql` to the relay after the existing migrations. Roll out the updated server and clients together. Do a staged rehearsal with test identities first. A client-only rollback cannot read version 4 traffic.
3. Open **one device per address** and let it connect. It keeps the original address and saves new, independent key material before enrollment. The first successful registration fixes both public keys for this address.
4. On that device, save a **new encrypted backup** under **Backups and linked devices**. Restore it on other devices before using them. A device that enrolled different keys first must supply the backup. An older backup alone cannot recover the new secrets. Losing every copy requires a new address.
5. Use **Backups and linked devices → Security → Check key registration** on the receiving device to publish the saved keys again and verify the relay returns the same signed binding. This keeps the original address and key material.

### If a message is on hold for missing keys

An empty result from a signed `keys:read` lookup can leave a failed message on the sender's device long after the contact has registered. The sender's local fingerprint alone cannot confirm registration.

- Open the affected one-to-one chat. While the chat is visible, Serotine checks again with increasing delays up to one minute. **Check again** runs a check immediately. A successful check verifies the signed binding for the full address and checks any saved fingerprint. It leaves failed messages on the device.
- Choose **Retry held sends** to retry just the sends held for missing keys in this conversation, including receipts. This checks the directory again before releasing them. **Failed · Retry** still retries one message. Both keep the original message IDs. Other conversations, other failures and direct-only sends are excluded from the batch.
- If the address still has no keys, open **Compare address and relay** on the sender's notice and on the recipient's registration result. Compare the full public address and relay origin over a trusted channel. Never exchange a backup or private key for this check. If they differ, resolve the account or server mismatch before sending.
- An open inbox checks its own registration again during sync after five minutes. If the relay returns an empty entry, the app republishes the same saved public keys and verifies the result. A mismatched binding stops the check. Keep the original installation and backups intact.
- Confirm the installed version and channel. The `v1.0.3-preview` build predates post-quantum support. Older builds may require an explicit retry on each message even after the recipient registers.
- For maintainers: stage the browser and Rust Worker from the same reviewed commit, retaining the existing D1/R2 and DO bindings. Verify the additive `0009_post_quantum_keys.sql` schema on the intended database; run the local Rust Worker and browser tests, including the synthetic pre-PQ migration and Retry, plus `npm run deploy:check`. Only after approval, publish the matching 1.0.4-or-newer artifact through the correct existing signing/distribution channel. For an unsigned development preview, the existing **Publish unsigned native preview** workflow is manual; it is not a production signing path. Its new version tag must point to the reviewed PQ-capable commit. Do not republish an old tag as if it were the new version or switch a production identity into a development store. Confirm the artifact `ARTIFACTS.json` commit, channel and version, and check the packaged `native-config.json` relay origin before distributing; keep the original installation and an encrypted backup. No release or deployment is part of this fix.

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
