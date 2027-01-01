#!/usr/bin/env node
/** Build the unchanged browser UI for the Rust service; no Next server runtime. */
import { migration, preview, previewDefines, witnesses } from "./v5-build-config.mjs"
import { buildClientCore } from "./build-client-core.mjs"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { FIRST_PAINT } from "../lib/first-paint.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const portable = process.argv.includes("--portable")
const peerOnly = portable || process.argv.includes("--peer-only")
if (peerOnly && preview) {
  throw new Error("The v5 preview needs an online directory. Build the peer client with SEROTINE_V5_PREVIEW unset.")
}
// Only advertise a download when this build creates it. Never reuse a prior
// build or attach a different protocol to an opt-in v5 preview site.
const includePeer = !peerOnly && !preview && process.argv.includes("--with-peer-download")
const download = "/downloads/Serotine.html"
if (includePeer) {
  execFileSync(process.execPath, [fileURLToPath(import.meta.url), "--portable"], { cwd: root, stdio: "inherit" })
}
const destination = path.join(root, "dist", portable ? "portable" : peerOnly ? "peer" : "client")
const globals = path.join(root, "app", "globals.css")
const core = await buildClientCore(root)
const routeWasm = process.env.SEROTINE_RUST_UI !== "0"
  ? (await (await import("./build-route-wasm.mjs")).buildRouteWasm()).toString("base64")
  : undefined
await rm(destination, { recursive: true, force: true })
await mkdir(destination, { recursive: true })
const result = await build({
  absWorkingDir: root,
  entryPoints: { app: path.join(root, "browser", "main.tsx"),
    ...(preview ? { recovery: path.join(root, "browser", "v5-recovery.ts") } : {}) },
  outdir: destination,
  bundle: true,
  format: "esm",
  platform: "browser",
  target: ["es2022"],
  minify: true,
  splitting: !portable,
  metafile: true,
  sourcemap: false,
  jsx: "automatic",
  tsconfig: path.join(root, "tsconfig.json"),
  entryNames: "assets/[name]-[hash]",
  chunkNames: "assets/[name]-[hash]",
  assetNames: "assets/[name]-[hash]",
  legalComments: "eof",
  alias: {
    "next/link": path.join(root, "browser", "link.tsx"),
    "next/navigation": path.join(root, "browser", "navigation.ts"),
  },
  define: {
    "__SEROTINE_PEER_DOWNLOAD__": JSON.stringify(includePeer ? download : ""),
    "__SEROTINE_PEER_ONLY__": JSON.stringify(peerOnly),
    ...previewDefines,
    "__SEROTINE_ROUTE_WASM__": JSON.stringify(routeWasm) ?? "undefined",
    "process.env.NODE_ENV": '"production"',
    // This is the existing intentionally public browser key. No other build
    // environment values are copied into the application bundle.
    "process.env.NEXT_PUBLIC_GIPHY_API_KEY": JSON.stringify(peerOnly ? undefined : process.env.NEXT_PUBLIC_GIPHY_API_KEY) ?? "undefined",
  },
  inject: [core],
  loader: { ".wasm": "binary", ".module.css": "local-css", ".woff2": "file", ".woff": "file", ".ttf": "file", ".png": "file", ".svg": "file" },
  external: ["/fonts/*", "/giphy/*"],
  plugins: [{
    // Dialogs import this package directly; only the wrapper itself gets the original.
    name: "serotine-remove-scroll",
    setup(builder) {
      const wrapper = path.join(root, "browser", "remove-scroll.tsx")
      builder.onResolve({ filter: /^react-remove-scroll$/ }, args => args.importer === wrapper ? undefined : { path: wrapper })
    },
  }, {
    name: "serotine-tailwind",
    setup(builder) {
      builder.onLoad({ filter: /[/\\]app[/\\]globals\.css$/ }, async args => {
        const css = await readFile(args.path, "utf8")
        const transformed = await postcss([tailwind({ base: root })]).process(css, { from: globals })
        return { contents: transformed.css, loader: "css", resolveDir: path.dirname(globals) }
      })
    },
  }],
  logLevel: "info",
  logLimit: 12,
})
const forbidden = Object.keys(result.metafile.inputs).filter(input => {
  const normalized = path.relative(root, path.resolve(root, input)).split(path.sep).join("/")
  return /^(?:app\/api(?:\/|$)|app\/actions(?:[./]|$)|lib\/db(?:[./]|$))/.test(normalized)
    || /(?:^|\/)node_modules\/(?:server-only|@opennextjs)(?:\/|$)/.test(normalized)
})
if (forbidden.length) {
  await rm(destination, { recursive: true, force: true })
  throw new Error(`Server modules crossed the static browser boundary: ${forbidden.join(", ")}`)
}
const entry = Object.entries(result.metafile.outputs).find(([, value]) => value.entryPoint === "browser/main.tsx")
if (!entry || !entry[1].cssBundle) throw new Error("The browser entry and stylesheet were not emitted.")
const browserPath = name => "/" + path.relative(destination, path.resolve(root, name)).split(path.sep).join("/")
const recovery = Object.entries(result.metafile.outputs).find(([, value]) => value.entryPoint === "browser/v5-recovery.ts")
if (preview && !recovery) throw new Error("Missing v5 backup worker")
const javascript = browserPath(entry[0])
const css = browserPath(entry[1].cssBundle)
await cp(path.join(root, "public"), destination, { recursive: true })
const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  ${peerOnly ? `<meta name="referrer" content="no-referrer">
  <meta http-equiv="Content-Security-Policy" content="connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'">` : ""}
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#c5dcd9" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#08151b" media="(prefers-color-scheme: dark)">
  <meta name="description" content="${peerOnly ? "Direct one-to-one messaging without a relay." : "Private, end-to-end encrypted chats, groups, and file sharing."}">
  <title>Serotine | Secure Communication</title>
  <link rel="icon" type="image/svg+xml" sizes="any" href="/serotine-icon.svg" data-serotine-tab-icon>
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  ${recovery ? `<meta name="serotine-v5-recovery" content="${browserPath(recovery[0])}">` : ""}
  <script>${FIRST_PAINT}</script>
  <link rel="stylesheet" href="${css}">
  <script type="module" src="${javascript}"></script>
</head>
<body class="min-h-dvh font-sans antialiased">
  <div id="root"></div>
  <noscript>Enable JavaScript to use Serotine. Your identity and encryption run on your device.</noscript>
</body>
</html>
`
if (portable) {
  const { writePortable } = await import("./portable.mjs")
  await writePortable({ root, destination, html, javascript, css })
} else {
  await writeFile(path.join(destination, "index.html"), html)
}
const artifacts = {}
if (includePeer) {
  const data = await readFile(path.join(root, "dist/Serotine.html"))
  const target = path.join(destination, download)
  await mkdir(path.dirname(target), { recursive: true })
  await writeFile(target, data)
  artifacts[download] = { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") }
}
for (const output of Object.keys(result.metafile.outputs)) {
  const data = await readFile(path.resolve(root, output))
  artifacts[browserPath(output)] = { bytes: data.length, sha256: createHash("sha256").update(data).digest("hex") }
}
await writeFile(path.join(destination, "asset-manifest.json"), JSON.stringify({ version: 1, javascript, css, artifacts }, null, 2) + "\n")
if (!peerOnly) await writeFile(path.join(root, "dist/client-migration-pins"), migration ? witnesses.join(",") : "")
process.stdout.write(`Static browser built: ${path.relative(root, destination)} (${Object.keys(artifacts).length} assets)\n`)

