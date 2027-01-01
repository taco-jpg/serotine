# Rust native host: isolated migration spike

Status: **experimental, not wired to any installed app, not a release.**
Baseline: main `d8e684678c5968c474cc472d87331afe3c8dbc36`, canonical
[SIP-10](https://github.com/taco-jpg/serotine/blob/SIP/SIPs/SIP-10-android-and-ios-apps.md).
This lane owns host capabilities, not the browser UI, client cryptography,
protocol, relay, or hosted bot. Do not change any live client or publish from
this directory.

## Decision

Evaluate Tauri 2 as the preferred eventual host, not a committed replacement.
Its MIT/Apache-2.0 licensing is compatible with the repository's MIT workspace;
review the pinned dependency tree and notices before adopting any crates/plugins.
Tauri uses OS WebViews (WebView2 on Windows, WKWebView on macOS/iOS,
Android System WebView), rather than bundling Electron's Chromium. This could
reduce package size, but memory, startup, WebRTC, JS/WASM and accessibility
parity are unmeasured; macOS Chromium -> WebKit is a substantive runtime change.
Native Kotlin/Swift/Win32/AppKit glue is legitimate for OS APIs. A custom
wry/tao shell is an alternative if Tauri's origin/IPC guarantees cannot be met,
but requires more lifecycle, mobile, signing and packaging work. Retaining
Electron/Capacitor while moving pure host logic to Rust is the safe fallback.
Do not force a language percentage.

Toolchain: start with repository-pinned Rust 1.101.0/edition 2024;
Windows MSVC C++ tools + WebView2, macOS Xcode, iOS Xcode/SDK and device targets,
Android SDK/NDK/JDK (current Android Java 21, SDK 36). Retain the current OS
support floor (Android API 26 with WebView 120+, iOS 16.4); validate, don't infer
support from a framework table. Pin Tauri and plugins only in a later isolated
host experiment; no dependencies added here.

References: [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/),
[WebView versions](https://v2.tauri.app/reference/webview-versions/),
[capabilities](https://v2.tauri.app/security/capabilities/),
[updater](https://v2.tauri.app/plugin/updater/),
[upstream license](https://github.com/tauri-apps/tauri/blob/dev/LICENSE.spdx).
Review Tauri IPC security advisories and current patched versions at adoption.

## First slice

`policy.rs` provides an independent pure Rust request gate, intended for a future
privileged native adapter behind the existing `NativeBridge.request` shape.
It models the exact eight routes / ten method combinations in
[`native/shared/transport.ts`](../shared/transport.ts),
[`native/desktop/security.cjs`](../desktop/security.cjs),
[`NativePolicy.java`](../mobile/android/app/src/main/java/app/serotine/client/NativePolicy.java),
and [`SerotineNativePlugin.swift`](../mobile/ios/App/App/SerotineNativePlugin.swift).
It admits only four existing headers, canonicalizes names, preserves bytes,
rejects duplicates and GET bodies, and bounds decoded request size to 8 MiB.
The 16 KiB printable ASCII header constraint is deliberately the conservative
intersection of desktop's 16 KiB bound and Android's ASCII policy; mobile
currently permits 32 KiB. This is not a claim of behavioral equivalence: check
real synthetic signed-event and file-header fixtures before wiring it up.
No requests, keys, storage, signatures, or base64 code are implemented here.
The existing renderer flushes durable state before request; preserve that
ordering and keep all ownership checks at the relay.

Run without Cargo, network, secrets or dependencies:
```sh
rustc --edition=2024 --test -D warnings native/rust-host/policy.rs -o /tmp/serotine-host-policy-tests
/tmp/serotine-host-policy-tests
```
CI is independent of the server workspace build. Synthetic tests exercise
method matrix, URL confusion, header injection/duplication/limits,
byte-preserving pass-through, GET bodies, and request size boundary.
Passing these is not evidence of native runtime or storage parity.

## Architecture and cutover checklist (all unchecked)

Future adapter: packaged renderer -> authenticated top-frame bridge -> narrow
Rust commands -> platform-specific OS APIs. Keep the existing native bridge
contract and server protocol. Separate command groups for transport, encrypted
snapshot, file picker/export, lifecycle, permission prompts, and update
metadata. Do not grant broad filesystem, shell, HTTP, remote IPC or plugin
permissions. Explicitly deny remote pages, subframes, generic asset proxies
and cookie bridges; use packaged assets only, secure context, strict CSP and
external-browser confirmation. Prove origin/top-frame provenance from the
actual WebView rather than trusting caller-supplied strings. Bound encoded
JSON/base64 before allocating, enforce canonical decoding, fixed packaged
HTTPS origin (including existing platform validation), host-generated Origin,
no cookies or redirects, 16 MiB bounded response, existing header filtering,
timeouts and no automatic replay; use supported libraries. No raw IPC in UI.

- [ ] Separate experimental builds with an independent test-only ID, origin,
  storage sandbox and relay. Never install over existing dev or production
  apps during the spike. Use no live accounts or existing backups.
- [ ] Production ID stays `app.serotine.client`, existing dev ID stays
  `app.serotine.client.dev`. Desktop currently uses `serotine://app/`,
  Android `https://localhost`, iOS `capacitor://localhost`. Prove exact
  equivalent security/origin behavior, or qualify an explicit same-identity
  migration before changing origins. Do not assume a Tauri default is equivalent.
- [ ] Desktop data roots: Windows LocalAppData/Serotine (or Serotine Dev),
  macOS Application Support equivalent, `native-v1/snapshot.v1.json` AES-GCM
  envelope with Electron safeStorage-protected key, AAD
  `serotine-native-snapshot-v1`. Preserve the actual format, protected key
  access, initialization sentinel, atomic commits, single writer, and Windows
  uncapped snapshot/backup behavior. Do not assume direct DPAPI/Keychain
  reads of Electron safeStorage are portable.
- [ ] Android `serotine.snapshot.v1` Android Keystore alias,
  app-private no-backup `snapshot.enc`, existing AES-GCM AAD/format,
  AtomicFile and sentinel. iOS bundle-ID + `.snapshot` Keychain service,
  device-only key, `snapshot.aesgcm` app-private envelope and nonpersistent
  WKWebView. Preserve backup exclusions and existing key access controls.
  Do not invent new crypto, export OS keys, weaken device-only restrictions,
  or overwrite a store that cannot be opened.
- [ ] Prefer existing supported encrypted backup import for a deliberate
  cross-device transfer; it is NOT lossless in-place migration (Backpack,
  drafts, private messages/access keys and remote bytes are excluded).
  Require same-address/PQ enrollment, exact history/outbox/file-bank/settings
  and private state retention for ordinary upgrades; use synthetic data and
  old/new executable compatibility fixtures. Preserve confirmation/archive
  semantics, linked-device limits, signed requests, retirement and immutable
  PQ registration. If key/store is missing, corrupt, locked or inaccessible,
  keep the original and show recoverable error, never create an identity.
- [ ] Demonstrate atomic migration with staged validation, no destructive
  source changes, interruption/power loss/low disk recovery, rollback that
  does not fork identity or silently lose newly committed messages,
  and a verified backup/recovery path. Existing hosts remain available until
  independently qualified. No resetting or erasing a real user profile.
- [ ] Test actual Windows x64 WebView2 and macOS arm64 WKWebView startup,
  offline history, close vs quit, minimize, save/flush, sleep/wake/reconnect,
  native file dialogs, confirmation on drop/share, permissions, keyboard
  navigation, zoom, high contrast and screen readers. Test actual Android
  and iOS Back/safe areas/keyboard, large text, TalkBack/VoiceOver, QR/camera,
  file/photo picker, permission denial, resume, force-stop and OS updates.
  Check direct/group messages, attachments, private content, expiry, outbox
  and backup round trips across browser + both old and new hosts.
- [ ] Preserve existing notifications, mute/block/private/identity rules;
  generic lock-screen alerts only, no content/keys/tokens in logs.
  Mobile remains foreground-only until separately qualified APNs/FCM
  registration and lifecycle; no closed-app guarantees. Preserve SIP-3
  calling UI and permission behavior; test real cross-network audio/video,
  device switching and denial, signed polling compatibility and WSS/P2P
  parity; native screen sharing stays disabled until qualified.
- [ ] Retain official GitHub Releases channel, Windows updater's preview vs
  stable separation, no silent restart/download or code loader, macOS
  unsigned preview limitations. Any new updater must verify its own
  signed metadata/artifacts AND existing OS signing identity, reject
  downgrade/wrong channel/architecture, and survive interrupted updates.
  Electron updater metadata is not automatically Tauri-compatible. Qualify
  install-over-update with identical app IDs, stable paths and existing
  publisher/team/Android signing keys, increasing Android/iOS build numbers.
  Windows Authenticode, macOS Developer ID + notarization, signed Android
  APK and iOS TestFlight/App Store route; no real signing credentials in
  this experiment. Preserve release workflow/version checks.
- [ ] Measure cold start, idle/active CPU/RSS, installed size, network and
  accessibility against current hosts on the actual target OS matrix.
  Review dependencies, SBOM, notices, security advisories, and all
  platform parity evidence before choosing Tauri or retiring existing hosts.

The main SIP-10 implementation document describes an earlier preview and
manual update behavior; current native README and desktop main code include
Windows in-app updater and Windows snapshot-limit exception. Do not use stale
documentation as evidence of current implementation or production readiness.
