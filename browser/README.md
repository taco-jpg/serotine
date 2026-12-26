# Static browser boundary

The Rust service serves this static browser application. The existing React and
TypeScript UI, IndexedDB storage, browser cryptography, WebRTC, and native bridge
remain the client implementation. This directory is not a Rust frontend rewrite.

`main.tsx` mounts the existing pages with the existing theme and viewport
providers. The chat layout remains mounted when a user switches conversations or
communities. `navigation.ts` and `link.tsx` provide the small routing boundary
previously supplied by Next.js, using real anchor elements and browser history.

Build from the repository root:

```sh
node scripts/build-client.mjs
```

Check the complete imported client TypeScript tree independently of the legacy
Next.js server and its generated types:

```sh
npx tsc --project browser/tsconfig.json --noEmit
```

The output is `dist/client/`: an HTML entry, content-hashed JavaScript and CSS,
bundled assets, and the unchanged public fonts, GIPHY attribution images, and
notification service worker. Tailwind and CSS modules are built at development
time. Neither Next.js nor OpenNext is loaded by the Rust service.

The optional GIPHY key uses the existing intentionally public
`NEXT_PUBLIC_GIPHY_API_KEY` build variable when supplied; otherwise it is read
through `/api/giphy/config`. No other environment values are embedded. Private
keys, profiles, database state, and server credentials are never build inputs.
The build rejects server actions, API modules, database adapters, server-only
packages, and OpenNext in the browser dependency graph. Building the browser
does not modify or reset browser storage.

`scripts/rust-browser-smoke.cjs` runs the actual bundled pages against an isolated
local Rust relay. It creates synthetic identities, verifies navigation, sends
encrypted messages and files, checks byte-exact downloads and reload persistence,
creates a community, checks mobile layout and routes, and reports browser errors. It
accepts a local origin through `SEROTINE_TEST_URL` (or the compatibility alias
`SEROTINE_RUST_TEST_ORIGIN`); it refuses external origins so the test cannot write
to a production relay. Without an origin, it starts the compiled Rust server
with a fresh temporary database and object directory.
