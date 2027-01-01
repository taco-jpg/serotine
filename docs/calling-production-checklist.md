# Calling production acceptance

Calling is not production-ready merely because signaling tests pass. Before marking SIP-3 Final, verify media on physical devices.

## Same-network direct call

1. Open the deployed Serotine build in current Chromium-based browsers on two physical devices.
2. Keep both pages open and place a voice call, then a video call.
3. Expand **Connection** while it is connecting.
4. Require a selected route (`Direct P2P`, `STUN-assisted P2P`, or `TURN relay`), nonzero received media, and audible/visible remote media.
5. If the route remains `Checking connection`, record the displayed ICE state, gathering state, and local/remote candidate counts. Do not treat signaling-only success as a pass.

## TURN fallback

Production needs both Worker secrets from the same Cloudflare Realtime TURN key:

- `CALL_TURN_KEY_ID`: the 32-character TURN key uid.
- `CALL_TURN_API_TOKEN`: that TURN key's server-side secret/key, not a general Cloudflare account API token.

A call that says **TURN fallback is unavailable** has not received usable managed TURN credentials. Fix the secrets/provider request before testing restrictive networks.

After TURN is configured, run the browser calling smoke test with direct candidates blocked in a network-capable environment and then repeat on two physical devices on different networks. The selected route must report `TURN relay`, and real audio/video must be received. Gathering a relay candidate by itself is not sufficient.

## Timing contract

WSS `changed` pushes are the fast path. The periodic poll is a recovery path for a missed push. Offer/answer/ICE signals remain deliberately short-lived at 30 seconds; reliability comes from polling substantially faster than that expiry window. Keep the fallback resync at 10 seconds or less so several recovery opportunities fit inside one signal lifetime. Do not stretch signal retention merely to compensate for slow polling.

## Current Rust runtime: local qualification

The automatic launcher in both calling browser suites targets the current compiled Rust Worker (`dist/worker/index.js` and `dist/client/index.html`), not `.open-next/worker.js`. It starts local workerd on loopback using a new persistence directory per run, checks the Rust `/healthz` response, disables AI and managed TURN, and supplies a loopback-only STUN URL. The existing tests generate synthetic identities and fake capture devices.

Run sequentially after installing the locked dependencies, building the current Rust Worker/browser, and installing Chromium:

```sh
node --test tests/calling-smoke-runtime.test.cjs
npm run build
npm run test:calling
npm run test:call-rooms
```

The launcher unit tests use a synthetic loopback subprocess and do not establish browser, Worker or media behavior. If the local browser cannot gather usable host ICE candidates, `SEROTINE_CALL_SMOKE_SIGNALING_ONLY=1` exercises signaling/capture/UI without claiming received RTP. A failure or skipped RTP check must remain visible in qualification reports.

An explicitly supplied `SEROTINE_BROWSER_ORIGIN` must be a plain loopback origin of a separately isolated current Rust runtime with disposable synthetic test data. Never point it at a live or forwarded production service. For the forced-relay browser suite, that isolated runtime must already be provisioned with managed TURN by an authorized operator; no credentials are obtained by this launcher. Use `SEROTINE_CALL_SMOKE_BLOCK_DIRECT=1` with that origin and without signaling-only mode. Browser filtering of candidate types is a controlled fixture, not proof of arbitrary physical NAT/firewall behavior.

## Screen sharing feasibility (not implemented)

The direct-call engine reserves a sendrecv video transceiver and already serializes camera track replacement through its video sender. A first screen-sharing design can reuse that sender rather than creating a relay or an additional media transport. Restrict the first implementation to an accepted, connected direct call and a browser exposing `navigator.mediaDevices.getDisplayMedia`; request display capture only from an explicit user gesture, with audio disabled. Never prompt on incoming calls or attempt silent recapture on reconnect. Browser or native-WebView capability and actual permission behavior must be verified; unsupported clients should not show a misleading action.

Keep display capture distinct from camera state: the existing authenticated media-state payload has only a camera boolean. Review capability negotiation and compatible source labeling before extending it. Define whether camera is stopped or temporarily retained; prefer stopping it and requiring an explicit choice to restore it. Track replacement can reject if the negotiated encoder envelope is exceeded; fail safely without disabling microphone audio, changing the DTLS fingerprint, or bypassing authorization. The existing generation/serialized replacement design must also cover late display permission, competing camera requests, user stop-sharing, hangup, revocation, and identity change. Every acquired display track must be stopped, and no recording or persistent history of screen contents should be added. Group/voice-channel sharing is separate work, not implied by this feasibility assessment.

## Physical qualification matrix (not executed)

Use disposable test identities, consenting testers, non-sensitive test patterns and authorized isolated infrastructure. Record exact build, browser/OS, route type, ICE state, received audio/video and cleanup outcomes without collecting raw SDP, addresses, credentials or private data.

| Scenario | Required observation |
| --- | --- |
| Same LAN, then independent Wi-Fi/cellular or other networks | Both directions of audio and moving video; selected candidate route and increasing media counters, not just signaling. |
| Forced TURN / restrictive networks | Selected TURN route with received audio RTP and decoded video; no direct candidate in the fixture; separately verify real restrictive-network behavior. |
| Device loss, permission denial, mute/camera and network interruption | Explicit consent; no capture on invite; audio-only answer; correct state through reconnect; bounded failure; all tracks released after end. |
| Concurrent answer, blocked/unaccepted contact, private call | One selected device; unauthorized invites cannot ring; private history remains absent. |
| Group and community | Signed membership and revocation; audio-only community channels; up to eight participants with independent pair failures and complete cleanup. |
| Background/suspend/closed app | Open-tab behavior only; test background behavior per platform and report misses; no closed-app guarantee or automatic media capture. |

Closed-browser calls require a separate, reviewed delivery and authentication mechanism. Native platform wake or notification integration must be verified on each supported OS and may at most alert/open the app until the user explicitly accepts. Do not treat a service worker, an installed native wrapper, or a notification capability alone as reliable incoming-call support.

The canonical SIP-3 proposal describes relay-only as the default; current `lib/call-ice.ts` and its tests intentionally use standard ICE with policy `all` and managed TURN fallback. The proposal also states a 15-second reconnect window while the current direct and room engines use 30 seconds by default. These are outstanding proposal/implementation discrepancies, not changes made by this test-harness PR. Resolve the routing privacy contract and timeout requirements with the SIP owner/security reviewer before Final status. Current implementation documentation also contains historical Next/OpenNext launch instructions; use the Rust runtime for the new qualification.

Do not mark SIP-3 Final on the basis of launcher tests, signaling-only runs, or this plan. Full browser/runtime, physical media, screen-sharing and closed-app follow-up gates remain unverified.
