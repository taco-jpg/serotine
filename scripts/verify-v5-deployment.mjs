// Read only public build markers and assets. No sign-in, messages or enrollment.
import { createHash } from "node:crypto"
import { pathToFileURL } from "node:url"
import { identifyBuild, release, resolveV5Build } from "./v5-build-config.mjs"

export async function verifyDeployment(origin, expected, request = fetch) {
  const base = new URL(origin)
  if (base.origin !== origin || !(base.protocol === "https:" ||
    (base.protocol === "http:" && ["127.0.0.1", "localhost"].includes(base.hostname)))) {
    throw new Error("Use a bare HTTPS origin or loopback.")
  }
  async function read(path, cap) {
    const response = await request(origin + path, { redirect: "error", cache: "no-store",
      credentials: "omit", signal: AbortSignal.timeout(20000) })
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${path}`)
    const chunks = []
    let size = 0
    for await (const chunk of response.body) {
      if ((size += chunk.length) > cap) throw new Error(`Unexpected size for ${path}`)
      chunks.push(chunk)
    }
    return Buffer.concat(chunks)
  }
  const status = JSON.parse(await read("/healthz", 4096))
  if (status.runtime !== "rust" || status.service !== "serotine" || status.ok !== true || status.build !== expected) {
    throw new Error("Worker health, revision or rollout settings do not match.")
  }
  const html = (await read("/", 262144)).toString()
  if (!html.includes(`<meta name="serotine-build" content="${expected}">`)) throw new Error("Browser revision or rollout settings do not match.")
  const manifest = JSON.parse(await read("/asset-manifest.json", 1048576))
  const app = html.match(/<script type="module" src="(\/assets\/app-[A-Z0-9]+\.js)">/)?.[1]
  const recovery = html.match(/<meta name="serotine-v5-recovery" content="(\/assets\/recovery-[A-Z0-9]+\.js)">/)?.[1]
  if (!app || app !== manifest.javascript || !recovery) throw new Error("Missing v5 application or recovery entry.")
  for (const path of [app, recovery]) {
    const data = await read(path, 16777216)
    const entry = manifest.artifacts?.[path]
    if (entry?.bytes !== data.length || createHash("sha256").update(data).digest("hex") !== entry.sha256) {
      throw new Error(`Asset mismatch for ${path}`)
    }
  }
  return { origin, build: expected, assets: [app, recovery] }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [, , origin, revision, mode] = process.argv
  if (!/^[0-9a-f]{40}$/.test(revision) || !["production", "staging"].includes(mode)) {
    throw new Error("Usage: node scripts/verify-v5-deployment.mjs ORIGIN COMMIT_SHA production|staging")
  }
  const selection = resolveV5Build(mode === "production" ?
    { WORKERS_CI: "1", WORKERS_CI_BRANCH: "main" } : process.env, release)
  if (!selection.migration) throw new Error("No enabled release settings to compare.")
  const evidence = await verifyDeployment(origin, identifyBuild(revision, selection))
  process.stdout.write(JSON.stringify(evidence) + "\n")
}
