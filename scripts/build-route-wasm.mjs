import { readFile } from 'node:fs/promises'
import { runRustBuild } from './rust-tools.mjs'

export async function readRouteWasm() {
  const bytes = await readFile(new URL('../client-core/pkg/web/route.wasm', import.meta.url))
  if (WebAssembly.Module.imports(new WebAssembly.Module(bytes)).length) throw new Error('Route Wasm must not have imports')
  return bytes
}

export async function buildRouteWasm() {
  await runRustBuild('route')
  return readRouteWasm()
}
