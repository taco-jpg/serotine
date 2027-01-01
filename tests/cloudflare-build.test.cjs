const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawnSync } = require('node:child_process')
const { createHash } = require('node:crypto')
const test = require('node:test')

const root = path.resolve(__dirname, '..')
const tools = import('../scripts/rust-tools.mjs')

test('Cloudflare downloads the wasm-bindgen that Cargo.lock was resolved with', async () => {
  const { DOWNLOADS } = await tools
  const locked = /name = "wasm-bindgen"\nversion = "([^"]+)"/.exec(fs.readFileSync(path.join(root, 'Cargo.lock'), 'utf8'))[1]
  assert.equal(DOWNLOADS['wasm-bindgen'].version, locked)
  for (const { version, url, sha256 } of Object.values(DOWNLOADS)) {
    assert.ok(url.startsWith('https://') && url.includes(version), url)
    assert.match(sha256, /^[0-9a-f]{64}$/)
  }
})

test('a download with other contents is refused', async () => {
  const { verify } = await tools
  const bytes = Buffer.from('serotine')
  verify(bytes, createHash('sha256').update(bytes).digest('hex'), 'example')
  assert.throws(() => verify(Buffer.from('something else'), createHash('sha256').update(bytes).digest('hex'), 'example'), /unexpected checksum/)
})

test('a plain wrangler deploy is pointed at the Rust Worker, and only on Cloudflare', async () => {
  const { deployRustWorker, onCloudflare } = await tools
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-deploy-'))
  try {
    await deployRustWorker(directory)
    const file = path.join(directory, '.wrangler/deploy/config.json')
    const { configPath } = JSON.parse(fs.readFileSync(file, 'utf8'))
    assert.equal(path.resolve(path.dirname(file), configPath), path.join(directory, 'wrangler.rust.toml'))
  } finally { fs.rmSync(directory, { recursive: true }) }
  assert.ok(fs.existsSync(path.join(root, 'wrangler.rust.toml')))
  assert.equal(onCloudflare({ WORKERS_CI: '1' }), true)
  assert.equal(onCloudflare({}), false)
})

test('elsewhere a missing tool is explained, and nothing is installed', () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-home-'))
  try {
    const env = { ...process.env, HOME: home }
    delete env.WORKERS_CI
    delete env.CARGO_HOME
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `import { prepareRustTools } from ${JSON.stringify(path.join(root, 'scripts/rust-tools.mjs'))}; await prepareRustTools('no-such-cargo')`], { encoding: 'utf8', env })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /The Rust Worker needs no-such-cargo.*https:\/\/rustup\.rs/)
    assert.deepEqual(fs.readdirSync(home), [])
  } finally { fs.rmSync(home, { recursive: true }) }
})

// A dry run skips this check, so only a real deployment would show it.
test('wrangler does not take the project for an OpenNext one and hand the deployment over', () => {
  assert.deepEqual(fs.readdirSync(root).filter(name => /^open-next\.config\./.test(name)), [])
  const script = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).scripts['build:legacy']
  assert.ok(fs.existsSync(path.join(root, /--openNextConfigPath (\S+)/.exec(script)[1])))
})
