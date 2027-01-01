import { execFileSync } from "node:child_process"
import { mkdir, writeFile } from "node:fs/promises"
import { resolve } from "node:path"
import { prepareRustTools } from "./rust-tools.mjs"
import { preview } from "./v5-build-config.mjs"

// Keep bindings outside dist/client. esbuild embeds the version-matched Wasm
// bytes in a hashed asset so cached clients cannot mix different ABIs.
export async function buildClientCore(root) {
  const cargo = process.env.CARGO || "cargo"
  await prepareRustTools(cargo)
  const out = resolve(root, "client-core/pkg/web")
  const args = ["--manifest-path", "client-core/Cargo.toml", "--locked"]
  if (preview) args.push("--features", "v5-preview")
  const run = (program, flags) => execFileSync(program, flags, { cwd: root, stdio: "inherit" })
  run(cargo, ["build", ...args, "--release", "--target", "wasm32-unknown-unknown"])
  const metadata = JSON.parse(execFileSync(cargo, ["metadata", ...args, "--format-version", "1", "--no-deps"], { cwd: root, encoding: "utf8" }))
  const wasm = resolve(metadata.target_directory, "wasm32-unknown-unknown/release/serotine_client_compat.wasm")
  await mkdir(out, { recursive: true })
  run("wasm-bindgen", [wasm, "--target", "web", "--out-name", "client", "--out-dir", out])
  const entry = resolve(out, "engine.mjs")
  await writeFile(entry, [
    'import * as core from "./client.js"',
    'import bytes from "./client_bg.wasm"',
    'function initialize() {',
    '  if (typeof WebAssembly === "undefined") return undefined',
    '  try { core.initSync({module: bytes}) } catch (error) {',
    '    if (error instanceof WebAssembly.CompileError) return undefined',
    '    throw error',
    '  }',
    '  return core',
    '}',
    'export const __SEROTINE_CLIENT__ = initialize()',
    '',
  ].join("\n"))
  return entry
}
