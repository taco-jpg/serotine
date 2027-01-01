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
  for (const key of ["SEROTINE_TEST_URL", "SEROTINE_RUST_TEST_ORIGIN", "SEROTINE_RUST_WORKER_ORIGIN",
    "SEROTINE_RUST_BROWSER_RUNTIME", "SEROTINE_RUST_BROWSER_ARTIFACTS", "SEROTINE_RUST_WORKER_ARTIFACTS"]) delete env[key]
  const run = (program, ...args) => execFileSync(program, args, { env, stdio: "inherit" })
  const worker = process.argv.includes("--worker")
  const migration = process.argv.includes("--migration")
  env.SEROTINE_V5_MIGRATION = migration ? "1" : "0"
  env.SEROTINE_V5_RELAY_ONLY = process.argv.includes("--relay-only") ? "1" : "0"
  env.SEROTINE_TEST_INSTALLED = "0"
  if (migration && !worker && env.SEROTINE_V5_RELAY_ONLY !== "1") {
    execFileSync(process.execPath, ["scripts/build-client.mjs"], { stdio: "inherit",
      env: { ...env, SEROTINE_V5_MIGRATION: "0", SEROTINE_V5_PREVIEW: "0" } })
    env.SEROTINE_TEST_V4_ASSETS = join(tmp, "before")
    cpSync("dist/client", env.SEROTINE_TEST_V4_ASSETS, { recursive: true })
  }
  if (migration && worker) env.SEROTINE_V5_RELAY_ONLY = "1"
  run(process.execPath, "scripts/build-client.mjs")
  if (worker) run(process.execPath, "scripts/build-worker.mjs")
  else run("cargo", "build", "--locked", "-p", "serotine-server")
  if (process.argv.includes("--installed")) {
    env.SEROTINE_RELAY_ORIGIN = "https://relay.example.com"
    env.SEROTINE_TEST_INSTALLED = "1"
    run(process.execPath, "scripts/native-build.mjs")
  }
  run(process.execPath, worker ? "scripts/rust-worker-smoke.cjs" : "scripts/rust-browser-smoke.cjs")
} finally { rmSync(tmp, { recursive: true, force: true }) }
