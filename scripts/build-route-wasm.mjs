/** Build the optional browser UI module without adding any Cargo dependencies. */
import { execFileSync } from "node:child_process"
import { mkdtemp, readFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export async function buildRouteWasm() {
  const temporary = await mkdtemp(path.join(tmpdir(), "serotine-route-wasm-"))
  try {
    const output = path.join(temporary, "route.wasm")
    execFileSync(process.env.RUSTC || "rustc", [
      "--edition=2024", "--target=wasm32-unknown-unknown", "--crate-type=cdylib",
      "-Copt-level=s", "-Clto=fat", "-Cpanic=abort", "-Cstrip=symbols",
      "--remap-path-prefix", root + "=serotine", "-o", output,
      path.join(root, "browser", "rust-ui", "route.rs"),
    ], { cwd: root, stdio: "inherit" })
    const bytes = await readFile(output)
    if (bytes.length > 32 * 1024) throw new Error("Route Wasm exceeds its 32 KiB uncompressed budget")
    const module = new WebAssembly.Module(bytes)
    if (WebAssembly.Module.imports(module).length !== 0) throw new Error("Route Wasm must not have imports")
    console.log("Optional Rust route module: " + bytes.length + " bytes (before base64/bundling)")
    return bytes
  } finally {
    await rm(temporary, { recursive: true, force: true })
  }
}
