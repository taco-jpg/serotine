# Browser Rust migration

The static browser builds both Rust modules by default. The small navigation module classifies routes. The [client crate](../client-core/README.md) handles packet validation, signed event transcripts, group invitations, retention scopes, private-message deletion controls, merging deletion markers, formatting and mentions. React and the messaging provider continue to own the UI lifecycle, storage and browser APIs. Neither module activates the native v5 experiment.

The route module may be disabled with `SEROTINE_RUST_UI=0`. This leaves client validation active. The local attributes `data-serotine-route-engine` and `data-serotine-client-engine` show which implementations were loaded. A restrictive script policy can prevent WebAssembly compilation. In that case the original v4 client remains available. Rejection by an initialized Rust verifier always ends that operation.

## Framework decision

| Option | Evaluation |
| --- | --- |
| Minimal Rust/Wasm (selected) | The route module needs no generated binding package. The separate client module uses wasm-bindgen. Keep browser anchors, existing React layout/theme and accessible controls. Bound raw Wasm to 32 KiB (uncompressed; base64 overhead is additional). The byte-only ABI has no imports or network access. |
| Leptos | Fine-grained reactive Rust UI, client-side mode and progressive enhancement; useful for future independently mounted islands. Adds a renderer/reactivity stack and transitive license/size audit. Avoid SSR/server functions in this migration. |
| Yew | React-like components/virtual DOM, client-side renderer and JS interop. Conceptually familiar, but mounting two full renderers duplicates work until migration finishes. |
| Dioxus | Rust signals and virtual DOM; cross-platform value, but its native/desktop choices are outside this lane. A second renderer/CLI is unjustified for dispatch. |

Upstream references: https://docs.rs/leptos/latest/leptos/ ; https://yew.rs/docs/advanced-topics/server-side-rendering ; https://docs.rs/yew/latest/yew/ ; https://github.com/DioxusLabs/dioxus . These frameworks have permissive upstream licenses (verify the exact selected crate and all transitives before adding one); stage 1 adds none. Rust's official toolchain is dual MIT/Apache-2.0: https://rust-lang.org/policies/licenses/ . This is an architecture decision, not a measured performance ranking. Accessibility/mobile suitability depends on the actual components, focus, keyboard, reduced motion, safe areas and browser tests; no framework guarantees it.

## Boundary and rollback

The existing browser adapter owns native History API, popstate/hashchange, anchors, external URL handling, scroll and query/fragment delivery. The new pure Rust classifier chooses landing, login, inbox, community, conversation candidate or 404. The existing TypeScript address parser still validates/decodes candidates. Route selection is synchronous (no second renderer or late provider remount); the same React page components and ChatLayoutClient instance remain. The current title/favicon behavior stays with the existing owners. Only normalized pathname bytes, bounded to 4096, cross a private non-shared module with zero imports; no query/fragment, message, key or storage access. The buffer is cleared after a call. The route module is embedded in the existing JS entry (no separate request, MIME issue or stale asset). Missing, denied, malformed, overlong or trapped input uses the exact previous dispatch. The local data-serotine-route-engine DOM attribute distinguishes actual Wasm execution from fallback; no telemetry.

No CSP change is required or proposed. A policy disallowing Wasm compilation will use fallback (see https://developer.mozilla.org/en-US/docs/Web/HTTP/Reference/Headers/Content-Security-Policy/script-src). Do not add unsafe-eval to enable it. Keep native/legacy builds unchanged.

## Reproduce (development only)

Install the pinned Rust toolchain, the wasm32-unknown-unknown target, the repository npm dependencies and Playwright Chromium. Then run

    cargo install wasm-bindgen-cli --version 0.2.131 --locked
    rustc --edition=2024 --test browser/rust-ui/route.rs -o /tmp/serotine-route-tests
    /tmp/serotine-route-tests
    SEROTINE_RUST_UI=1 node --test tests/rust-ui-route.test.cjs
    SEROTINE_RUST_UI=1 npm run build:client
    npm run typecheck:client
    cargo build --locked -p serotine-server

Start an isolated server in a disposable directory (do not reuse a real profile/database):

    scratch=$(mktemp -d)
    target/debug/serotine-server --listen 127.0.0.1:3017 --public-origin http://127.0.0.1:3017 --database "$scratch/relay.sqlite3" --objects "$scratch/objects" --assets dist/client

In another terminal:

    SEROTINE_TEST_URL=http://127.0.0.1:3017 node scripts/rust-ui-route-smoke.cjs
    SEROTINE_TEST_URL=http://127.0.0.1:3017 npm run test:rust-browser

The first browser test requires actual Wasm (fallback alone cannot pass), creates a new synthetic identity, exercises same-document keyboard navigation, direct and community views, draft, Back/Forward, mobile, reload and 404, then deliberately blocks Wasm in an isolated browser context. The existing smoke covers protocol/PQ, two identities, unread badge, attachments and broader responsive regression. Stop the local relay afterwards. Run the normal build without SEROTINE_RUST_UI to roll back; no migration or data rewrite is needed. These are qualification commands, not evidence they have been run.

## Further migration gates (do not remove React prematurely)

1. Qualify route dispatch in Chromium, WebKit, Firefox, slow CPU/network, and current supported mobile browsers; measure actual manifest gzip/Brotli deltas, first paint, navigation latency, memory and CSP fallback. Compare against the same baseline, not a server benchmark.
2. Next, mount one independently owned, read-only presentation island (e.g. a static empty/information panel) using the existing semantic CSS tokens. Use a minimal DOM adapter or evaluate Leptos CSR if stateful islands justify it; measure the real dependency graph/bundles before committing. Never let two renderers mutate the same DOM subtree.
3. Define typed read-only view snapshots and explicit, narrow action intents against the existing application provider. Keep private keys, raw storage and protocol out of UI code. Gradually migrate inbox rows, settings panels and navigation shell, preserving aria-current, native links, dialog focus, touch targets, custom palettes, unread/privacy and reduced motion.
4. Migrate conversation rendering/composer last after parity for all current features: direct/group/community invites/links and admission, archived/request views, backups/retirement, QR, profiles, private/plugin consent, receipts, drafts, files/Backpack, mentions/pins/polls, direct-only and calls. Preserve SIP 1–18 and PQ/v5 lane ownership. Keep one live application provider throughout. Do not copy secret-bearing state or create second protocol/storage engines.
5. Remove React only after existing browser/legacy coverage has equivalent Rust-backed tests and measured accessibility, desktop/mobile, responsiveness and security regression parity. Roll back individual islands before changing any identity or storage behavior.

No merge, deployment, or release is implied by this staged migration.
