# Direct messaging without a relay

The peer edition connects two browsers. Open the portable file on each device or serve the static build from any HTTPS origin. Neither person needs to run a server. The two copies can come from different places. A website serves the app files only.

Regular release builds offer **Download the peer edition** on the login page. The link fetches a static copy of Serotine.html before sign-in. Open the saved file in a desktop browser. The download contains no accounts, existing history or site API keys. The link is absent from v5 preview builds and clients built without the download.

## Start a chat

1. Open **Serotine.html** in a current desktop Chromium browser or visit the static site. Use a separate browser profile for initial testing. Each person creates their own identity.
2. Open **Invite a friend** and exchange the public addresses or QR codes through a trusted channel. Each person chooses **Add contact** and verifies the other's full address. Never send a backup or private key.
3. Open that contact and choose **Pair devices** on both screens. A direct connection can reveal network addresses to the other person. If the devices are on different networks, both people can opt into STUN before pairing. The STUN operator sees the requesting IP. By default no STUN server is contacted.
4. One person chooses **Create connection code** and shares it privately. The other pastes it and clicks **Use code**, then returns the reply code. The first person pastes that reply and clicks **Use code**. Each signed code expires after one minute and contains network information. Keep it out of public links and logs.
5. Wait for **Connected directly**, then choose **Back to chat**. Compare fingerprints in Security over an independent channel. Keep both tabs open while exchanging messages or direct files (up to 2 MiB per file).

If a code expires, cancel and start again. If there is no route, try the same local network or optional STUN. Some network combinations cannot connect without a relay. No TURN or server mailbox is available. Disconnecting or closing a tab ends the session. Reconnect and retry any unconfirmed send explicitly.

## What stays on the device

The peer build fixes the transport at compile time. It uses the signed direct setup protocol, exchanges public bundles on the verified WebRTC channel, checks their bindings and pins, and sends v4 encrypted messages with acknowledgments. It skips server enrollment, directory lookups, signaling, sync, WebSockets, and attachment uploads. A content security policy blocks HTTP API connections. Optional STUN discovers routes. It does not carry chat traffic.

Browser storage still holds device keys, contacts, preferences, drafts and local history. A portable HTML file contains the app only. Copying that file does not transfer an identity or history. Browser storage can vary by browser, profile, origin and file location. Back up the identity and verify the backup before moving it, clearing browser data or changing origins. Avoid private browsing for persistent identities.

This build supports one-to-one sessions. Group delivery, communities, calls, hosted bots, pending relay items and offline delivery still require other infrastructure. The opt-in v5 preview also depends on an online directory. Use a new identity for the peer build. Do not switch a v5 account back to v4.

## Build and verify

Use the repository's Node and Rust toolchains, the wasm32-unknown-unknown target and the matching wasm-bindgen CLI from the main build. Leave SEROTINE_V5_PREVIEW unset.

```sh
npm ci
npm run build:peer
npm run build:portable
npx playwright install chromium
npm run test:peer
npm run test:peer -- --portable
```

To test the regular site download, run `npm run build:client -- --with-peer-download` followed by `npm run test:peer -- --portable --download`. The test downloads the file from the login page, compares its bytes to the standalone build and uses that copy for the peer session.

The static site lives in `dist/peer/`. Serve it at the root of a dedicated HTTPS origin with a fallback to `index.html` for app routes. No Worker, API, D1, R2, Durable Object, or account credential is needed. Disable analytics, script injection and access logging where possible. The host can see requests for the app. Internal chat navigation keeps contact addresses in local browser history state, out of request URLs. The standalone file is `dist/Serotine.html` and opens directly without a web host.

The default smoke test requires an actual WebRTC route. It checks bidirectional messages, file delivery, disconnect and absence of API traffic. On an isolated machine with no ICE candidates, `npm run test:peer -- --no-ice` checks rejection and absence of fallback instead. That check alone cannot verify delivery.

## Keep the current deployment recoverable

The existing build and deployment commands target the regular service. Publishing this peer edition separately leaves the current queues and data intact. Before replacing a production origin, retain the old client and database backups, drain pending deliveries, test restored identities and agree on how to handle unsupported features. Verify real connections on the intended networks. Make a separate decision about removing old infrastructure after users have switched. Never delete relay storage as part of a static build.
