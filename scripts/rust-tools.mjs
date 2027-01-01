import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { delimiter, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** What Cloudflare's build machine (Workers Builds, x86_64 Linux) downloads. Everything is pinned
 * and checked before it runs. The Rust version itself comes from rust-toolchain.toml. */
export const DOWNLOADS = {
  rustup: {
    version: '1.29.4',
    url: 'https://static.rust-lang.org/rustup/archive/1.29.4/x86_64-unknown-linux-gnu/rustup-init',
    sha256: 'dd881cd289f588cae10e098b675fe77e2dc66cba7246a2ef2381f33a0f363c13',
  },
  // Must match wasm-bindgen in Cargo.lock: the tool refuses a module built with another version.
  'wasm-bindgen': {
    version: '0.2.131',
    url: 'https://github.com/wasm-bindgen/wasm-bindgen/releases/download/0.2.131/wasm-bindgen-0.2.131-x86_64-unknown-linux-musl.tar.gz',
    sha256: '98086fb6ceb07d67906c476c7d1ea86fa1a0c6b8ccf5d1023acdaf7088fec862',
  },
}

export const onCloudflare = (env = process.env) => env.WORKERS_CI === '1'

/** Cloudflare runs a plain `wrangler deploy`, which would read wrangler.toml, the settings of the
 * legacy Next.js server. This file is Wrangler's own way for a build to name the settings instead. */
export async function deployRustWorker(directory = root) {
  const folder = resolve(directory, '.wrangler/deploy')
  await mkdir(folder, { recursive: true })
  await writeFile(join(folder, 'config.json'), JSON.stringify({ configPath: '../../wrangler.rust.toml' }) + '\n')
}

export function verify(bytes, sha256, name) {
  const actual = createHash('sha256').update(bytes).digest('hex')
  if (actual !== sha256) throw new Error(`${name} has an unexpected checksum: ${actual}`)
}

const works = program => spawnSync(program, ['--version'], { cwd: root, stdio: 'ignore' }).status === 0
const run = (program, args, cwd = root) => execFileSync(program, args, { cwd, stdio: 'inherit' })

async function download(name, folder) {
  const { url, sha256, version } = DOWNLOADS[name], file = join(folder, url.slice(url.lastIndexOf('/') + 1))
  console.log(`Installing ${name} ${version}`)
  run('curl', ['--fail', '--silent', '--show-error', '--location', '--proto', '=https', '--retry', '3', '--output', file, url])
  verify(await readFile(file), sha256, name)
  return file
}

/** Makes cargo and wasm-bindgen available on PATH, or explains what is missing. */
export async function prepareRustTools(cargo = 'cargo') {
  const missing = [cargo, 'wasm-bindgen'].filter(program => !works(program))
  if (!missing.length) return
  if (!onCloudflare()) throw new Error(`The Rust Worker needs ${missing.join(' and ')}. Install Rust from https://rustup.rs, then run: cargo install wasm-bindgen-cli --version ${DOWNLOADS['wasm-bindgen'].version} --locked`)
  const bin = join(process.env.CARGO_HOME || join(homedir(), '.cargo'), 'bin')
  await mkdir(bin, { recursive: true })
  process.env.PATH = bin + delimiter + process.env.PATH
  const folder = await mkdtemp(join(tmpdir(), 'serotine-rust-'))
  try {
    if (missing.includes(cargo)) {
      const installer = await download('rustup', folder)
      await chmod(installer, 0o755)
      run(installer, ['-y', '--no-modify-path', '--profile', 'minimal', '--default-toolchain', 'none'])
      run('rustup', ['toolchain', 'install'])
    }
    if (missing.includes('wasm-bindgen')) {
      const archive = await download('wasm-bindgen', folder)
      run('tar', ['-xzf', archive, '-C', bin, '--strip-components=1', '--wildcards', '*/wasm-bindgen'])
    }
  } finally { await rm(folder, { recursive: true, force: true }) }
}

// Cloudflare's fresh build image can start without Cargo. Bootstrap once,
// then hand the actual build to the same Rust executable used locally.
export async function runRustBuild(target) {
  const cargo = process.env.CARGO || 'cargo'
  await prepareRustTools(cargo)
  execFileSync(cargo, ['run', '--locked', '-p', 'serotine-build', '--', target], {
    cwd: root, stdio: 'inherit', env: { ...process.env, SEROTINE_NODE: process.execPath },
  })
}
