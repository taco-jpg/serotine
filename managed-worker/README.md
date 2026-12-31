# Managed Moshenic Worker — isolated stage 1 (not deployable yet)

Scope: regular `taco-jpg/serotine`, current v4 wire protocol. This directory is additive; it changes neither the regular relay nor the existing Chromium-hosted bot, shared client migration, or private research workspace. No public Worker, real identity, account binding, credentials, production data, or paid plan was created. No new cryptographic construction or v5 migration is included.

## Proposed target

A separate Workers Free service with one SQLite-backed Durable Object per explicitly provisioned bot profile. The lightweight front door authenticates the owner/agent using supported OAuth and forwards only bounded requests to the DO. The DO, not the relay, is the ordinary recipient: its own standard uncompressed P-256 address, independent PQ key seeds, authentic signed key enrollment, pinned directory binding, original hybrid v4 envelope and v3 event verification. Only an explicitly approved conversation can become readable. The owner cannot read group content through owner-review tools. A visible disclosure must be sent as an ordinary Serotine message, with successful delivery to all relevant recipients before eligibility. Replies use the canonical local conversation and the validated event ID, not a caller-supplied destination. The endpoint may decrypt messages addressed to its own identity; the relay cannot. The cloud endpoint and authorized agent necessarily handle the bot's plaintext, so E2EE does not mean secrecy from those endpoints.

The Worker must not host Chromium, a local companion or a user-controlled computer. It must not impersonate a human identity. Keep independent random profile encryption key in an authorized Worker secret binding, not the DO database; persist the bot identity, seeds, grant state, directory pins and replay journal in sealed records. Key material must survive restart, fail closed on missing/corrupt state, and require explicit authorized provisioning; never silently regenerate the same address's PQ keys. At-rest encryption does not protect against a compromised authorized endpoint or cloud runtime, and plaintext metadata/traffic patterns are not all concealed from Cloudflare. Explicitly design recovery and authenticated backup before live provisioning.

## Included code

- `src/lib.rs`: Rust-only policy, plus an optional wasm-bindgen JSON boundary. All inputs are internal trusted verification results, NOT externally accepted flags. Rejects unverified/legacy/private content, stale or partial sync, blocked or closed relationships, obsolete membership/revisions, missing disclosure delivery, cross-conversation reply routing, owner review of group messages, and repeat agent actions. The group cap of eight, seven-day window, 30-second fresh-snapshot gate and 8 KB UTF-8 reply cap are conservative stage choices, not changes to the public protocol. The WASM wrapper has not been compiled or integrated.
- `page-store.mjs`: bounded response reader and AES-GCM sealed storage with row/profile-bound authenticated data; atomic page staging, one-row cursor commit, immutable pin updates, retention fences, reservation journal, reply rates and generic notification. It targets the Durable Object transactional storage interface; only the synthetic transactional mock has executed. Internal callers must supply fully verified results and recheck the Rust gate before dispatch. No generic storage/read/reply HTTP route exists.
- `tests/page-store.test.mjs`: eight passing Node tests using synthetic opaque packets and a serializable atomic storage mock. They exercise storage crash/rollback, pin immutability, cursor and limits, no replay reservation, storage integrity, bounded stream and retention fences. They do not perform real Serotine E2EE or measure Cloudflare CPU/memory.
- `tests/wire-smoke.mjs`: an unexecuted integration probe intended to use the existing Serotine crypto/client modules and actual native Rust relay on a random loopback port, with two generated synthetic identities, ordinary signed/authenticated v4 encrypted messages, same-event reply, and a conflicting authentic PQ enrollment attempt. Bundles distinct client module instances to avoid the in-process local-key shortcut. Transport is the only substituted module. Reports Node timing and RSS, not WASM/workerd limits. The probe is not a complete managed bot and needs verification against the pinned repository revision.

## Qualification commands (developer/CI, not owner device requirements)

Apply this directory or the accompanying new-file patch to a checked-out repository in a controlled development environment. The only command actually run here was:

```
node --test managed-worker/tests/page-store.test.mjs
```

Eight passed, zero failed on Node 22.16.0. The code is intentionally not in the parent workspace. In a Rust-equipped test environment, compile/test the policy and generate its lockfile separately, then qualify the optional WASM build:

```
cargo test --manifest-path managed-worker/Cargo.toml
cargo build --manifest-path managed-worker/Cargo.toml --target wasm32-unknown-unknown --release --features wasm
```

Use a compatible wasm-bindgen CLI to generate an actual Worker-compatible binding. With the existing Serotine dependencies installed, its normal `dist/client/index.html` build present and `target/debug/serotine-server` built, execute `node managed-worker/tests/wire-smoke.mjs` in the same synthetic environment. Do not configure production URLs or credentials. This is a required qualification gate, not a result from this run. Then use local workerd/Miniflare with SQLite DO storage, crash/restart and fault injection; verify actual WASM policy invocation, authentic peer enrollment, durable pinning, receive/reply, disclosure, membership changes, owner/agent roles and generic notification. No deployment is part of this patch.

## Resource budget (documented limits vs. measured results)

Cloudflare Workers Free: 10 ms active CPU per HTTP request, 128 MB per isolate including JS and WASM, 100,000 requests/day, 50 subrequests/request. Put PQ and bulk processing in the DO, never in the public request parser/forwarder. SQLite-backed DOs are available on Free; DO documentation lists a 30-second default CPU limit for an invocation, 100,000 requests/day, 13,000 GB-s/day, 100,000 SQLite rows written/day, 5 million rows read/day, and 5 GB total account storage. A single continuously active 128 MB DO consumes approximately 11,059 GB-s/day, leaving little margin for other DOs. Avoid persistent timers, idle processing, and unnecessary open connections; use alarm scheduling and hibernation where supported. These are account-wide quotas; existing relay usage is unknown. No promise of free capacity.

At 60-second idle polling, one bot needs about 1,440 alarm invocations/day before backlog or agent requests. An empty poll in this adapter writes four metadata/retention records plus one alarm scheduling row, approximately 7,200 row writes/day, excluding retries and other services. Backlog processing and each outbound recipient add work and writes. Enforce a global budget/circuit breaker with headroom, then increase the interval or pause rather than upgrade. Alarms are at-least-once and may retry; a reserved ambiguous reply is never automatically sent again. One active invocation per profile, one incoming PQ operation or one outbound recipient at a time, bounded continuation after the cursor transaction. Full relay pages contain at most 50 packets of 128,000 characters; raw response cap is 8 MiB, not a heap limit. A full page can be ~6.4 MB before JSON overhead. Decoding, parse copies, encryption copies and WASM linear memory can amplify that; staged storage is not proof that 128 MB is sufficient. Current staging retains at most one full bounded page, commits one row at a time and caps retained state at 32 MiB / 5,000 rows and reply journal at 5,000. Storage and journal caps currently stop processing; production needs authenticated retention/compaction without losing pin or replay fences.

Qualification targets (proposed, not measured): p99 front door CPU under 5 ms, p99 DO CPU under 3 s for a maximum allowed single work unit, peak combined isolate memory under 64 MB, and adequate measured account-level request/write/duration headroom. Include fresh isolate startup, maximum packets and eight-member groups, malformed/expensive packet inputs, ML-KEM/ML-DSA enrollment/seal/open, directory reads, replay, OAuth validation, and maximum-length legitimate data. Record separate CPU, wall time, and peak memory. Do not equate Node RSS with isolate usage. If parsing a maximum existing feed or any legitimate packet exceeds budget, fail closed and revisit bounded streaming or a compatible relay pagination improvement with its owner. Moving the endpoint does not fix an existing relay's own ERROR1102.

Workers' opt-in `webcrypto_modern_algorithms` flag documents ML-KEM-1024 and ML-DSA-87 support. Native primitives could help, but no conversion, new suite, or substitution is authorized by this stage. Prefer shared Rust client v4 implementation when available; verify exact existing serialization, deterministic seed/key encoding, signature format, authenticated binding, combiner/KDF, ciphertext, and cross-implementation vectors before adopting any native crypto path. Do not use v5 experimental algorithms or downgrade if a primitive is unavailable. No measured PQ CPU or memory result exists here.

## Remaining integration boundary

The following must exist and be tested before even a synthetic end-to-end Worker claim: actual shared v4 client adapter (not raw relay JSON or caller-provided verification flags); secure bootstrap/profile recovery; strict ordinary request signing and enrollment including immutable ownership; durable key pin checks on all operations; canonical group/admission state from verified events, signed invite/join/disclosure and retention state; encrypted notification eligibility and ticket index; validated agent/owner subject and scoped authorization; serialized DO orchestration including current retention fence reconciliation, fresh recheck and outbox handling; per-recipient group fanout with failure reporting; real Worker config and local runtime test. No external HTTP or MCP methods are implemented here. Do not expose storage primitives as tools, permit group content in owner review, allow supplied recipient lists or arbitrary message send, or mark verified state based on the relay's claims alone.

MCP is a supported remote HTTPS connector mechanism, subject to account permissions, with OAuth for owner and agent access. It is not evidence of an arbitrary ChatGPT Dot webhook or inbound-message wake API. A later separately authorized scheduled/agent pull may retrieve only a generic `{pending: true/false}` flag; actual read and reply requests must be separately authorized, scoped and verified. Generic notification must not include text, sender, conversation, ticket, or count. No connector was installed, no Dot trigger was configured, and no automatic reply or notification was delivered.

## Platform references (checked December 30, 2026)

- https://developers.cloudflare.com/workers/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/limits/
- https://developers.cloudflare.com/durable-objects/platform/pricing/
- https://developers.cloudflare.com/durable-objects/api/alarms/
- https://developers.cloudflare.com/workers/runtime-apis/web-crypto/
- https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-1xxx-errors/error-1102/
- https://help.openai.com/en/articles/12584461-connecting-custom-mcp-servers-in-chatgpt
