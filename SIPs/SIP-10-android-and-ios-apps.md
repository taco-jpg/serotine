---
sip: 10
title: Android, iOS, Windows, and macOS apps
author: sodium-qed
status: Accepted
created: 2026-09-13
updated: 2026-12-30
---

# SIP-10: Android, iOS, Windows, and macOS apps

## Summary

Make Serotine available as installable Android, iPhone/iPad, Windows, and macOS apps, sharing the existing messaging experience and identities. Provide a signed Android APK, TestFlight followed by an App Store release for iPhone/iPad, a Windows `.exe` installer, and a macOS `.app` distributed in a `.dmg`. An initial implementation is merged and development previews exist; this SIP does not certify signed four-platform production distribution or commit to a release date.


## Implementation status (2026-12-30)

The initial implementation merged into main on 2026-09-25 in [PR #69](https://github.com/taco-jpg/serotine/pull/69). This proposal is **Accepted, not Final**. Android/iOS use Capacitor, Windows/macOS use Electron, and all four bundle the shared interface with native encrypted snapshot storage, constrained signed relay access, native backup/file dialogs, and development/manual signing workflows.

Hosted Windows/macOS development packaging, iOS Simulator compilation and isolated Windows Electron runtime checks are reported in PR #69; development builds and [v1.0.3 Preview](https://github.com/taco-jpg/serotine/releases/tag/v1.0.3-preview) exist. The reviewed main declares version 1.0.4, with no published 1.0.4 release at review time. Production signing/distribution, physical-device install/update, backup/restore, media/network qualification and live native messaging remain open. The preview is not a signed four-platform production release. Native storage has documented beta limits (64 MiB encoded snapshot, 16 MiB files, 32 MiB file bank). Mobile background push/share-in and native WSS calling remain follow-up work; the initial native calling compatibility path uses signed HTTPS polling.

See [implementation, limits, validation and release gates](https://github.com/taco-jpg/serotine/blob/be0ba9057b17384bce6029a4f363836855dd6c44/docs/SIP-10-apps.md). The acceptance checks below remain binding; shared-source tests alone do not establish platform support.

## Motivation

Opening Serotine in a mobile browser adds friction around finding the app, transferring an identity, choosing files, and returning to a conversation. Installed apps would give Serotine a home-screen presence and access to platform features while retaining compatibility with people using the website.

On desktop, a dedicated app would let users launch Serotine from Start or the Dock, keep conversations separate from browser tabs, and use system notifications and file dialogs. Windows and macOS downloads extend the same app proposal.

An app package alone does not solve background delivery, identity migration, or platform usability. Those behaviors should be designed explicitly so users know what installing the app actually provides.

## Proposal

### Installation and updates

| Platform | Initial distribution | Later distribution |
| --- | --- | --- |
| Android | Signed release APK from official Serotine GitHub Releases, with version, supported Android versions, checksum, and installation instructions | Google Play distribution using an Android App Bundle if pursued; retain an official APK route |
| iPhone and iPad | Signed iOS/iPadOS builds distributed through TestFlight | App Store release after review |
| Windows | Signed `.exe` installer from official Serotine GitHub Releases, installing the Serotine executable and a Start menu entry | Optional Microsoft Store distribution; keep an official direct download |
| macOS | Developer ID-signed and notarized `.app` in a `.dmg` from official Serotine GitHub Releases, with installation into Applications | Optional Mac App Store distribution, evaluated separately from the iOS release |

An IPA is the Apple app archive counterpart to an APK, but publishing an IPA download is not the general iPhone installation plan. Use Apple's signing and provisioning process for development builds and TestFlight for beta users. Apple's [TestFlight guide](https://developer.apple.com/testflight/) describes tester installation and external beta review; its [build-upload guide](https://developer.apple.com/help/app-store-connect/manage-builds/upload-builds/) describes submission through App Store Connect.

Choose stable Android application, Windows application, and Apple bundle identifiers before the beta. Keep the bundled WebView origin stable across releases, or explicitly migrate stored state before changing it. Plan compatible signing certificates across direct APK and any later Play distribution so switching channels does not require uninstalling. An ordinary update should preserve the identity, conversations, file bank, and settings. Android release updates need a compatible signing identity and increasing version codes; protect the release key and document recovery rather than generating a new key each build. See [Android app signing](https://developer.android.com/studio/publish/app-signing).

Show the installed version and link to the official update channel. Direct APK updates go through Android's installer; iPhone/iPad updates use TestFlight or the App Store. Windows and macOS direct-download updates follow the desktop release process below. Do not replace bundled application code through an unreviewed remote update mechanism in the first version. Explain that uninstalling or clearing app data can remove local data, and provide encrypted export before the user chooses either.

### Desktop distribution and updates

For Windows, publish the signed installer with its version, supported OS versions, CPU architecture, checksum, and release notes. For macOS, publish the same information for a signed and notarized disk image containing the app bundle. The `.app` is the application; the `.dmg` is its download/install container. iOS TestFlight and IPA distribution do not substitute for a Mac release.

Use Authenticode signing for Windows releases and Developer ID signing plus notarization for direct macOS distribution. Keep signing credentials out of source code and downloadable artifacts. Signing identifies the publisher but does not guarantee the absence of Windows reputation warnings. Follow [Microsoft's code-signing guidance](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options), [Apple Developer ID](https://developer.apple.com/developer-id/), and [Apple notarization guidance](https://developer.apple.com/documentation/security/notarizing-macos-software-before-distribution).

The first desktop beta can use a visible update notice linking to the official signed download. Any later in-app updater must authenticate release metadata and artifacts, reject tampered or incompatible updates, and recover from interrupted installation without losing local data. Do not restart during an active call or transfer without confirmation. Keep application identifiers and data locations stable, migrate storage safely, and document recovery if a migration fails.

Publish a tested support matrix before beta: Windows versions and x64/ARM64 builds, and macOS versions and Apple silicon/Intel builds. Only advertise combinations actually supported; this proposal does not commit to every architecture at launch. Explain what uninstalling removes or leaves behind, and provide encrypted export and an explicit local-data removal option.

### Shared mobile experience

Keep the compact conversation layout, dark/light/system appearance, contacts, private groups, message controls, media, GIFs, and existing encrypted messaging. Support narrow phones and the additional space on tablets without requiring hover. Back navigation, safe areas, keyboard resizing, text scaling, TalkBack, and VoiceOver should work naturally.

Use system file/photo pickers for attachments, native save/share actions for exports, and camera access for contact QR scanning. Request camera or microphone permission only when the corresponding action needs it. A cancelled or denied permission leaves chat usable.

Support sharing text, links, and files into Serotine from another app. Always show the destination conversation and a preview, then require an explicit Send; opening a share intent or extension must never transmit content by itself. Incoming contact links and QR scans likewise show a confirmation. Platform-specific share extensions may follow the first installable beta if necessary.

### Desktop experience

Reuse Serotine's conversations, contacts, groups, communities, themes, attachments, and message controls in a resizable desktop window. Support keyboard navigation, accessible focus and text scaling, native file-open/save dialogs, drag-and-drop attachments, and platform shortcuts. Dropped files and incoming share/contact links require the same preview and confirmation as the web client; they never send automatically.

Offer native notifications with the same generic previews, mute/block/private-chat rules, and identity checks described below. Define window-close, minimize, and Quit behavior clearly. If enabled, a Windows tray or macOS menu-bar presence can keep the process available after the window closes; show that it is still running and provide an explicit Quit. Launch at login is opt-in. A fully quit app is offline unless a separately specified background service exists; this SIP does not promise otherwise.

Recover after sleep, wake, network changes, and reconnect without duplicating messages or losing queued work. Explain interrupted calls and transfers. Request camera and microphone access when needed, handle denial recoverably, and test any claimed screen-sharing support with the platform's permission model.

Keep desktop calling aligned with [SIP-3](SIP-3-voice-and-video-calling.md): WSS carries signaling and WebRTC carries media, using direct P2P first and the project's configured STUN/TURN policy. Packaging introduces no separate calling protocol or media relay. Test desktop-to-browser and desktop-to-desktop calls before claiming calling support.

### Existing identities and cross-platform transfer

At first launch, offer **Create identity** and **Restore / link existing identity**. Browser storage and installed-app storage are separate: do not imply that an existing browser address or chat history will appear automatically.

Use the existing password-encrypted full backup to transfer an identity between Windows, macOS, Android, iPhone/iPad, and browser clients. Import through a system file picker, validate the backup before changing the active identity, and preserve the existing confirmation/archive behavior when the app already has a different identity. A successful import retains the same public address, so contacts can continue messaging it.

Preserve existing backup exclusions, private-message rules, identity retirement, and linked-device limitations. The current file bank and drafts are not in backups; explain that these do not transfer unless a later backup-format change explicitly adds support. Import is not a new device-revocation system: linked clients still share an identity key. These behaviors are documented in the [application README](https://github.com/taco-jpg/serotine/blob/main/README.md).

Read previously stored history without a connection. Clearly distinguish offline, waiting to retry, relay accepted, delivered, and read states. Resume retained-event synchronization when the app becomes active or reconnects, without duplicating messages or losing pending sends. Do not promise recovery beyond the relay's retention window without a newer backup.

### Notifications and background behavior

The first mobile beta may synchronize only while active, provided that limitation is visible. Treat closed-app mobile notifications as a separate implementation milestone within this SIP: wrapping the website does not make its polling run indefinitely in the background.

Evaluate Android push delivery and Apple Push Notification service with authenticated device registration, token rotation/removal, and identity-switch cleanup. Notification permission is optional. Keep plaintext messages, contact names, private keys, and backup passwords out of provider payloads; prefer an opaque wake-up or generic activity signal. Any provider will still learn some device and timing metadata.

Default lock-screen alerts to generic wording. Preserve mute, block, archive, mention-only, message-request, and private-chat rules. If the client cannot safely determine whether an event is eligible for an alert while suspended, suppress the alert until it can, or revise the push design before claiming those rules are supported. Tapping an alert must resolve it against the current local identity.

Push is a hint to synchronize, not proof of delivery. Battery restrictions, suspension, force-stop, and permission denial need explicit testing; never promise uninterrupted background networking. On desktop, background operation requires a running process and remains subject to sleep and network availability. Background voice/video calls remain coordinated with [SIP-3](SIP-3-voice-and-video-calling.md), not automatically enabled by installing the app.

## Security & Privacy

Store irreplaceable identity and history in native persistent storage rather than relying solely on WebView localStorage or IndexedDB; Capacitor documents [WebView storage eviction risks](https://capacitorjs.com/docs/guides/storage). Use app-private persistent storage and evaluate Android Keystore, Apple Keychain, and Windows OS-backed credential protection for the local encryption key that protects stored identity material. This must remain compatible with deliberate password-encrypted export; do not claim the shared identity key is hardware-bound or non-exportable.

Explicitly define OS cloud-backup and device-transfer exclusions for keys, plaintext messages, private content, and temporary shared files. Do not silently introduce an unencrypted backup path. Clean up decrypted preview/export staging files when no longer needed. Keep secrets and message contents out of logs and crash reports.

Limit any native bridge to the packaged trusted UI and narrowly defined actions. Open untrusted external pages outside that bridge. On desktop, do not give message content or downloaded attachments shell execution or unrestricted filesystem access; validate every privileged bridge request. Validate incoming links and files, preserve attachment limits and integrity checks, and continue to reject untrusted HTML or scripts in messages.

Packaging does not add forward secrecy or change Serotine's endpoint trust model. Preserve existing encryption, ownership proofs, replay checks, and retirement enforcement. App signing protects the update chain; it does not make a compromised device or malicious application release safe.

## Compatibility

Android, iOS, Windows, macOS, and browser clients should exchange the same message/event and backup formats. Keep platform code behind small transport, storage, file, and lifecycle interfaces instead of creating separate platform protocols.

Retain compatibility with the web client and detect unsupported features. App releases can lag behind website deployments, so relay changes need a supported-client-version policy and a clear update prompt that does not strand locally stored data.

Other draft SIPs are not prerequisites for shipping the basic installed clients. Native capabilities should not automatically be exposed to the proposed [plugin system](SIP-5-plugin-system.md).

## Alternatives

A progressive web app could provide installation-like convenience with less platform maintenance, but would not fulfill the requested mobile packages and Windows/macOS downloads. A full Kotlin/Swift rewrite gives deeper native control but duplicates substantial interface work. A wrapper that only loads the live website is another option, but gives less control over offline startup and executable updates.

## Open Questions

- Who owns the Android and Windows signing credentials, Apple Developer Program membership, distribution accounts, and ongoing release maintenance?
- Which OS versions, devices, desktop CPU architectures, and accessibility settings are supported at launch?
- Is Capacitor suitable for mobile after a prototype, and which desktop shell best supports Serotine's storage, WebRTC, accessibility, and update requirements?
- Which storage implementation preserves current backup behavior and survives app upgrades safely?
- Which push service and metadata tradeoffs are acceptable, and must background notifications ship before a public release?
- Should inbound mobile sharing arrive in the initial beta on both mobile platforms, or in the next milestone?
- Should desktop background operation be enabled by default, and when should a verified in-app updater replace manual updates?

## Implementation Notes

For mobile, start by evaluating a bundled [Capacitor](https://capacitorjs.com/docs) client that reuses React components and TypeScript messaging logic, with separate Android and iOS projects. Keep the Next.js/OpenNext server and Cloudflare D1 relay hosted. The current server-enabled application cannot simply be copied into an APK, IPA, EXE, or app bundle as a running backend.

Evaluate Electron, Tauri, or another desktop shell with a small Windows/macOS prototype before selecting one. Reuse the React interface and TypeScript messaging logic where practical, while isolating native storage, notifications, file dialogs, and lifecycle handling. Bundle the trusted interface for offline startup. Validate WebRTC and media permissions on both platforms; shared source code alone does not establish runtime compatibility.

The [relay client](https://github.com/taco-jpg/serotine/blob/main/lib/relay-client.ts) uses same-origin requests, and the [relay route](https://github.com/taco-jpg/serotine/blob/main/app/api/relay/route.ts) validates request origin. A bundled client has a different origin. Prototype a constrained native HTTP adapter to an explicitly configured HTTPS relay, or a narrowly scoped installed-client-origin policy, while retaining the browser endpoint's protections and all signed authentication. Do not globally relax CORS or remove ownership checks to make the wrapper work.

Plan Android SDK/Gradle builds, iOS builds on macOS/Xcode, and Windows/macOS desktop release builds, with pinned toolchains, distinct development/release identifiers, and signing credentials outside the repository and artifacts. Before App Store submission, review the complete app against current Apple requirements; [minimum functionality](https://developer.apple.com/app-store/review/guidelines/#minimum-functionality) includes more than simply repackaging a website. Native sharing, reliable local history, and platform navigation are proposed product features, not a guarantee of approval.

Suggested milestones:

1. Prove packaged startup, authenticated relay access, storage persistence, and backup round trips on one real Android device and one real iPhone.
2. Ship signed Android and TestFlight betas with core messaging, mobile media controls, explicit background limitations, and an upgrade path.
3. Prove desktop startup, authenticated relay access, persistent storage, backup round trips, and WebRTC compatibility on real Windows and Mac systems; then ship signed Windows EXE and notarized macOS DMG betas with a documented update path.
4. Add and test inbound sharing, privacy-preserving notifications, and each platform's background behavior, then decide readiness for wider distribution. Mobile and desktop milestones can progress independently.

Before accepting an implementation, verify:

- New install, same-address restore, wrong-password/corrupt-backup failure, existing-identity switch, process death, reboot, low-storage failure, and update all preserve the intended data or fail recoverably without silently replacing the identity.
- Browser, Android, iOS, Windows, and macOS clients exchange direct/group messages, attachments, and backups; private content stays excluded, expiry is applied before display on resume, and deleted history does not reappear.
- Offline/reconnect, duplicate events, interrupted uploads, relay retirement, and unsupported client versions behave correctly.
- Android Back, iPhone/iPad safe areas, on-screen keyboards, large text, screen readers, QR scanning, file pickers, and cancelled permissions work on physical devices.
- Share payloads require destination confirmation and Send; untrusted pages cannot invoke privileged native actions.
- Any claimed background alerts respect muted/blocked/private conversations and are tested under suspension, force-stop, token changes, identity changes, and disabled notifications.
- Windows/macOS clean install, launch, close versus Quit, optional launch at login, offline startup, sleep/wake, network changes, and uninstall/data-removal behavior match the documented support matrix.
- Desktop keyboard navigation, screen readers, notifications, file dialogs, drag-and-drop, camera/microphone permission denial, and supported WebRTC calls work on physical Windows and Mac systems.
- Desktop updates preserve identity/history/settings, recover from interruptions, and reject invalid signatures or unsupported packages; any in-app updater verifies metadata as well as the download.
- Release signatures and install-over-update behavior are checked, and builds contain no signing credentials, private user data, or development endpoints.
