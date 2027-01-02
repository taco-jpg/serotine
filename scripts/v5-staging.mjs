// Prepare an isolated snapshot for the staging operator. Never deploy from this script.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { identifyBuild, release, resolveV5Build } from "./v5-build-config.mjs"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")

export function stagingConfig(prod, env) {
  const { STAGING_ORIGIN: origin, STAGING_WORKER: name, STAGING_D1_DATABASE: database_name,
    STAGING_D1_ID: database_id, STAGING_R2_BUCKET: bucket_name } = env
  const dns = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/
  if (![name, bucket_name].every(v => typeof v === "string" && dns.test(v))
      || typeof database_name !== "string" || !/^[a-zA-Z0-9_-]+$/.test(database_name)
      || typeof database_id !== "string" || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(database_id)) {
    throw new Error("Set STAGING_WORKER, STAGING_D1_DATABASE, STAGING_D1_ID (UUID) and STAGING_R2_BUCKET.")
  }
  const url = new URL(origin)
  const workers_dev = url.hostname.endsWith(".workers.dev")
  if (url.origin !== origin || url.protocol !== "https:" || url.hostname.endsWith(".")
    || url.hostname === "serotine.peni667.org"
    || (workers_dev && (url.hostname.split(".").length !== 4 || url.hostname.split(".")[0] !== name))) {
    throw new Error("Use the approved bare HTTPS staging origin for this Worker.")
  }
  if (name === prod.name || prod.d1_databases.some(db => db.database_name.toLowerCase() === database_name.toLowerCase() ||
    db.database_id.toLowerCase() === database_id.toLowerCase()) ||
    prod.r2_buckets.some(bucket => bucket.bucket_name === bucket_name)) {
    throw new Error("Staging must use a different Worker, D1 database and R2 bucket from production.")
  }
  // Never inherit routes, remote bindings, services, account overrides or arbitrary variables.
  return {
    name, main: prod.main, compatibility_date: prod.compatibility_date,
    compatibility_flags: prod.compatibility_flags, workers_dev, preview_urls: false,
    assets: prod.assets, rules: prod.rules, migrations: prod.migrations, triggers: prod.triggers,
    durable_objects: { bindings: prod.durable_objects.bindings.map(({ name, class_name }) => ({ name, class_name })) },
    d1_databases: [{ binding: "serotine_db", database_name, database_id }],
    r2_buckets: [{ binding: "serotine_files", bucket_name }],
    vars: { SEROTINE_STORAGE_VERSION: prod.vars.SEROTINE_STORAGE_VERSION, SUMMARY_AI_ENABLED: "false" }
  }
}

export function checkStagingBuild(phase, sha, env, reviewed, html, wasm) {
  if (env.WORKERS_CI || env.WORKERS_CI_COMMIT_SHA || env.SEROTINE_V5_PREVIEW ||
      (phase === "v4" && (env.SEROTINE_V5_MIGRATION || env.SEROTINE_V5_WITNESS_KEYS)) ||
      env.SEROTINE_BUILD_REVISION !== sha || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error("Use an isolated staging checkout with SEROTINE_BUILD_REVISION set to HEAD.")
  }
  const selected = resolveV5Build(env, reviewed)
  if (selected.witnesses.some(point => reviewed.witnessPublicKeys.includes(point))) {
    throw new Error("Staging must use separate witnesses from production.")
  }
  const expected = identifyBuild(sha, selected)
  if (!["v4", "canary", "migration"].includes(phase) || expected.split("/")[1] !== phase
    || !html.includes(`<meta name="serotine-build" content="${expected}">`) || !wasm.includes(expected)) {
    throw new Error("Rebuild both browser and Worker for this revision, phase and staging selection.")
  }
  return expected
}

async function prepare(phase) {
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim()
  if (git("status", "--porcelain")) throw new Error("Start from a clean staging checkout.")
  const { experimental_readRawConfig } = await import("wrangler")
  const { rawConfig, redirected } = experimental_readRawConfig({ config: join(root, "wrangler.rust.toml") })
  if (redirected) throw new Error("Use the checked-in configuration without deployment redirects.")
  const config = stagingConfig(rawConfig, process.env)
  const folder = join(root, ".wrangler")
  mkdirSync(folder, { recursive: true })
  const snapshot = mkdtempSync(join(folder, "v5-staging-"))
  try {
    for (const part of ["client", "worker"]) {
      cpSync(join(root, "dist", part), join(snapshot, "dist", part), { recursive: true })
    }
    const build = checkStagingBuild(phase, git("rev-parse", "HEAD"), process.env, release,
      readFileSync(join(snapshot, "dist/client/index.html"), "utf8"),
      readFileSync(join(snapshot, "dist/worker/serotine_worker_bg.wasm")))
    const path = join(snapshot, "wrangler.json")
    writeFileSync(path, JSON.stringify(config, null, 2) + "\n")
    const wrangler = dirname(createRequire(import.meta.url).resolve("wrangler/package.json"))
    execFileSync(process.execPath, [join(wrangler, "bin/wrangler.js"), "deploy", "--dry-run", "--config", path],
      { cwd: snapshot, stdio: "inherit", env: { ...process.env, WRANGLER_SEND_METRICS: "false" } })
    process.stdout.write(JSON.stringify({ dryRun: true, build, config: path }) + "\n")
  } catch (error) {
    rmSync(snapshot, { recursive: true, force: true })
    throw error
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) await prepare(process.argv[2])
