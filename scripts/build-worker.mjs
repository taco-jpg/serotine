import { execFileSync } from 'node:child_process'
import { mkdir, writeFile, readFile } from 'node:fs/promises'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deployRustWorker, onCloudflare, prepareRustTools } from './rust-tools.mjs'
import { buildId, canaryAccountHashes, migration, witnesses } from './v5-build-config.mjs'
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const out = resolve(root, 'dist/worker')
const cargo = process.env.CARGO || 'cargo'
// Bind both halves of a migration release to one ordered list of public keys.
// Never derive the client trust roots from the running relay.
const pins = migration ? witnesses.join(',') : ''
const client = await readFile(resolve(root, 'dist/client/index.html'), 'utf8')
if (!client.includes(`<meta name="serotine-build" content="${buildId}">`)) {
  throw new Error('Rebuild the browser and Worker together with the same migration settings.')
}
const run = (program, args) => execFileSync(program, args, { cwd: root, stdio: 'inherit',
  env: { ...process.env, SEROTINE_COMPILED_MIGRATION_PINS: pins,
    SEROTINE_COMPILED_CANARY_HASHES: canaryAccountHashes.join(','), SEROTINE_COMPILED_BUILD: buildId } })
await prepareRustTools(cargo)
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
if (onCloudflare()) await deployRustWorker()
process.stdout.write(`Built regular Serotine Rust Worker (${binary.length} Wasm bytes). Build ${buildId}\n`)
