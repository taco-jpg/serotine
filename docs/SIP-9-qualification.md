# SIP-9 qualification: Force P2P

Scope: [canonical SIP-9](https://github.com/taco-jpg/serotine/blob/SIP/SIPs/SIP-9-force-p2p-mode.md). This is a code-level hardening and synthetic qualification pass, not a release or physical-network certification.

## Policy and synthetic checks

- The authenticated setup binds identities, session, expiry and direct-only policy. SDP permits only direct ICE candidates; configured ICE servers are STUN-only. No TURN or message/file relay is added.
- Only the single data-channel transport's explicitly selected, succeeded candidate pair with direct local and remote candidate types is accepted. Historical nominated pairs, missing statistics, ambiguous transports and relay candidates fail closed. Browsers that do not expose sufficient evidence remain unavailable; this is an intentional privacy-over-availability choice.
- Session closure is terminal. A failed send or acknowledgement timeout closes the channel; a same-ID retry requires fresh negotiation. Direct-only event identity and recipient binding is checked before any content is encrypted.
- Run `node --test tests/direct-protocol.test.cjs tests/direct-transport.test.cjs tests/direct-signaling.test.cjs tests/conversation-route.test.cjs`, then `npm run typecheck:client` and `npm run test:direct`. The existing browser smoke uses synthetic identities and a local server with explicit relay/file request counters; it is not distinct-network validation.

## Remaining physical-device release gates (not performed)

| Scenario | Acceptance evidence |
| --- | --- |
| Two different networks (home Wi-Fi/mobile data), two real devices, supported browsers/native WebViews | Signed mutual agreement; explicit selected candidate pair with both types direct; successful text and small file; verified file hash; authenticated ACK; zero content requests to relay/file endpoints. |
| Restrictive NAT/firewall, offline/suspended peer, unsupported stats/legacy client, consent mismatch | Clear connecting/unavailable/failed state, local draft retained, no TURN or relay payload. |
| Network handoff/ICE restart or drop mid-frame/file; reconnect | No stale selected-pair approval; failed/unconfirmed state, fresh session, identical event ID retry with no duplicate visible message; canceled/incomplete file handling. |
| Mode switch, reload, backup restore and second device | Previously direct-only content cannot be released to relay; relay-only privacy preference respected. |
| Privacy | Confirm warning about peer network-address exposure; setup records expire and logs omit SDP/candidates/addresses; measure only aggregate signaling versus relay payload bytes. |

Use only synthetic test identities and innocuous payloads in a controlled environment. Retain redacted evidence (candidate types, counts, timing, outcome) rather than addresses, SDP, real chat contents, credentials or production records. No claim of universal NAT traversal: direct-only must remain unavailable when no verifiable direct path exists. Do not mark SIP-9 Final on synthetic evidence alone.
