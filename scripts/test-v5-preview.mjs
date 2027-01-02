/** Synthetic preview only. Private observer keys stay in separate temporary directories. */
import { cpSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { execFileSync } from "node:child_process"
import { initWitness } from "./v5-witness.mjs"

const tmp = mkdtempSync(join(tmpdir(), "v5-observers-"))
const observers = ["first", "second"].map(name => join(tmp, name))
try {
  const env = { ...process.env, SEROTINE_V5_PREVIEW: "1",
    SEROTINE_V5_WITNESS_KEYS: observers.map(dir => initWitness(dir)).join(","),
    SEROTINE_TEST_WITNESSES: JSON.stringify(observers) }
  for (const key of ["WORKERS_CI", "WORKERS_CI_BRANCH", "SEROTINE_V5_CANARY_HASHES",
    "SEROTINE_TEST_URL", "SEROTINE_RUST_TEST_ORIGIN", "SEROTINE_RUST_WORKER_ORIGIN",
    "SEROTINE_RUST_BROWSER_RUNTIME", "SEROTINE_RUST_BROWSER_ARTIFACTS", "SEROTINE_RUST_WORKER_ARTIFACTS"]) delete env[key]
  const run = (program, ...args) => execFileSync(program, args, { env, stdio: "inherit" })
  const worker = process.argv.includes("--worker")
  const migration = process.argv.includes("--migration")
  env.SEROTINE_V5_MIGRATION = migration ? "1" : "0"
  env.SEROTINE_V5_RELAY_ONLY = process.argv.includes("--relay-only") ? "1" : "0"
  env.SEROTINE_TEST_INSTALLED = "0"
  const migrateBrowser = migration && env.SEROTINE_V5_RELAY_ONLY !== "1"
  const canary = process.argv.includes("--canary")
  if (canary && !migrateBrowser) throw new Error("--canary requires a migration browser rehearsal.")
  env.SEROTINE_TEST_CANARY = canary ? "1" : "0"
  const calls = process.argv.includes("--calls")
  if (calls && !migrateBrowser) throw new Error("--calls requires a local migration browser rehearsal.")
  env.SEROTINE_TEST_CALLS = calls ? "1" : "0"
  if (calls) {
    env.CALL_STUN_URLS = ""
    delete env.CALL_TURN_KEY_ID
    delete env.CALL_TURN_API_TOKEN
  }
  if (migrateBrowser) {
    const before = { ...env, SEROTINE_V5_MIGRATION: "0", SEROTINE_V5_PREVIEW: "0", SEROTINE_V5_WITNESS_KEYS: "" }
    execFileSync(process.execPath, ["scripts/build-client.mjs"], { stdio: "inherit", env: before })
    env.SEROTINE_TEST_V4_ASSETS = join(tmp, "dist/client")
    cpSync("dist/client", env.SEROTINE_TEST_V4_ASSETS, { recursive: true })
    if (worker) {
      execFileSync(process.execPath, ["scripts/build-worker.mjs"], { stdio: "inherit", env: before })
      cpSync("dist/worker", join(tmp, "dist/worker"), { recursive: true })
      env.SEROTINE_TEST_V4_CONFIG = join(tmp, "wrangler.rust.toml")
      cpSync("wrangler.rust.toml", env.SEROTINE_TEST_V4_CONFIG)
      env.SEROTINE_RUST_BROWSER_RUNTIME = "worker"
    }
  }
  // For a canary, the two selected account addresses become known only
  // after the v4 browser profiles have been created.
  if (!canary) {
    run(process.execPath, "scripts/build-client.mjs")
    if (worker) run(process.execPath, "scripts/build-worker.mjs")
  }
  if (!worker) run("cargo", "build", "--locked", "-p", "serotine-server")
  if (process.argv.includes("--installed")) {
    env.SEROTINE_RELAY_ORIGIN = "https://relay.example.com"
    env.SEROTINE_TEST_INSTALLED = "1"
    run(process.execPath, "scripts/native-build.mjs")
  }
  run(process.execPath, worker && !migrateBrowser ? "scripts/rust-worker-smoke.cjs" : "scripts/rust-browser-smoke.cjs")
} finally { rmSync(tmp, { recursive: true, force: true }) }
