#!/usr/bin/env node
/** Build the unchanged browser UI for the Rust service; no Next server runtime. */
import { runRustBuild } from "./rust-tools.mjs"
import { build } from "esbuild"
import postcss from "postcss"
import tailwind from "@tailwindcss/postcss"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { FIRST_PAINT } from "../lib/first-paint.mjs"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const portable = process.argv.includes("--portable")
const peerOnly = portable || process.argv.includes("--peer-only")
const withDownload = !peerOnly && process.argv.includes("--with-peer-download")
const mode = portable ? "portable" : peerOnly ? "peer" : withDownload ? "web-download" : "web"
const destination = path.join(root, "dist", peerOnly ? mode : "client")
const globals = path.join(root, "app", "globals.css")
// The Rust binary drives the build. This adapter owns the Node plugin APIs.
if (process.argv[2] !== "--bundle") {
  await runRustBuild(mode)
} else {
  await bundle()
}

async function bundle() {
  const previewDefines = JSON.parse(process.env.SEROTINE_CLIENT_DEFINES)
  const preview = previewDefines.__SEROTINE_V5_PREVIEW__ === "true"
  const core = path.join(root, "client-core/pkg/web/engine.mjs")
  const routeWasm = process.env.SEROTINE_RUST_UI !== "0"
    ? (await (await import("./build-route-wasm.mjs")).readRouteWasm()).toString("base64")
    : undefined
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
      "__SEROTINE_PEER_ONLY__": JSON.stringify(peerOnly),
      "__SEROTINE_PEER_DOWNLOAD__": JSON.stringify(withDownload ? "/downloads/Serotine.html" : ""),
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
  const inputs = Object.keys(result.metafile.inputs).map(input =>
    path.relative(root, path.resolve(root, input)).split(path.sep).join("/"))
  process.stdout.write(JSON.stringify({ inputs, outputs: result.metafile.outputs, firstPaint: FIRST_PAINT }))
}
