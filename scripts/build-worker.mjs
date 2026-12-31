import { execFileSync } from 'node:child_process'
import { cp, mkdir, rm, writeFile, readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(root, 'dist/worker')
const cargo = process.env.CARGO || 'cargo'
const run = (program, args) => execFileSync(program, args, { cwd: root, stdio: 'inherit', env: process.env })
run(cargo, ['build', '--locked', '--release', '--target', 'wasm32-unknown-unknown', '-p', 'serotine-worker'])
const metadata = JSON.parse(execFileSync(cargo, ['metadata', '--no-deps', '--format-version', '1'], { cwd: root, encoding: 'utf8' }))
const wasm = resolve(metadata.target_directory, 'wasm32-unknown-unknown/release/serotine_worker.wasm')
await mkdir(out, { recursive: true })
run('wasm-bindgen', [wasm, '--target', 'web', '--no-typescript', '--out-name', 'serotine_worker', '--out-dir', out])
const binary = await readFile(resolve(out, 'serotine_worker_bg.wasm'))
if (!binary.subarray(0, 4).equals(Buffer.from([0, 97, 115, 109]))) throw new Error('Missing compiled Worker module')
// Platform ABI glue only: request handlers and Durable Object logic are Rust.
await writeFile(resolve(out, 'index.js'), `import {initSync,fetch,scheduled,RelayRealtimeStore,CallSignalingHub} from './serotine_worker.js';\nimport wasmModule from './serotine_worker_bg.wasm';\ninitSync({module:wasmModule});\nexport {RelayRealtimeStore,CallSignalingHub};\nexport default {fetch,scheduled};\n`)
await writeFile(resolve(out, 'package.json'), '{"type":"module"}\n')
// Keep Cloudflare's _headers control file out of dist/client (native/browser).
// This directory travels with the existing dist/worker release artifact.
const assets = resolve(out, 'assets')
const client = resolve(root, 'dist/client')
await readFile(resolve(client, 'asset-manifest.json'))
await rm(assets, { recursive: true, force: true })
await cp(client, assets, { recursive: true })
await writeFile(resolve(assets, '_headers'), [
  '/assets/*',
  '  X-Content-Type-Options: nosniff',
  '  Referrer-Policy: no-referrer',
  '  X-Frame-Options: DENY',
  '  Permissions-Policy: camera=(self), microphone=(self), geolocation=()',
  '',
].join('\n'))
console.log(`Built regular Serotine Rust Worker (${binary.length} Wasm bytes).`)
