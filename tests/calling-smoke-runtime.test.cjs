const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { callingRuntime, localOrigin } = require('../scripts/calling-smoke-runtime.cjs')

async function freePort() {
  const server = net.createServer()
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
  const port = server.address().port
  await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
  return port
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'calling-runtime-test-'))
  const artifacts = path.join(root, 'artifacts')
  const previous = [process.env.SEROTINE_BROWSER_ORIGIN, process.env.SEROTINE_CALL_SMOKE_BLOCK_DIRECT]
  delete process.env.SEROTINE_BROWSER_ORIGIN
  delete process.env.SEROTINE_CALL_SMOKE_BLOCK_DIRECT
  t.after(() => {
    for (const [index, name] of ['SEROTINE_BROWSER_ORIGIN', 'SEROTINE_CALL_SMOKE_BLOCK_DIRECT'].entries()) {
      if (previous[index] === undefined) delete process.env[name]; else process.env[name] = previous[index]
    }
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { root, artifacts }
}

test('calling smoke accepts plain loopback origins only', () => {
  assert.equal(localOrigin('http://127.0.0.1:3183/'), 'http://127.0.0.1:3183')
  assert.equal(localOrigin('http://[::1]:3183'), 'http://[::1]:3183')
  for (const value of ['https://example.test', 'ftp://localhost', 'http://user:secret@localhost', 'http://localhost/extra', 'http://localhost/?extra=1', 'http://localhost/#extra']) assert.throws(() => localOrigin(value))
})

test('calling smoke rejects legacy-only builds and unprovisioned forced TURN', async t => {
  const { root, artifacts } = fixture(t)
  fs.mkdirSync(path.join(root, '.open-next'))
  fs.writeFileSync(path.join(root, '.open-next/worker.js'), '')
  await assert.rejects(callingRuntime(root, 3183, artifacts), /Build the Rust Worker/)
  process.env.SEROTINE_CALL_SMOKE_BLOCK_DIRECT = '1'
  await assert.rejects(callingRuntime(root, 3183, artifacts), /isolated, TURN-enabled local Rust Worker/)
})

test('calling smoke launches the Rust entrypoint with fresh isolated local storage and stops it', async t => {
  const { root, artifacts } = fixture(t)
  const port = await freePort()
  for (const file of ['dist/worker/index.js', 'dist/client/index.html', 'node_modules/wrangler/bin/wrangler.js']) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    fs.writeFileSync(path.join(root, file), '')
  }
  // A synthetic Wrangler subprocess records the launch contract and serves a
  // loopback health response. No actual Wrangler, browser, TURN or call runs.
  fs.writeFileSync(path.join(root, 'node_modules/wrangler/bin/wrangler.js'), `
const fs = require('node:fs'), path = require('node:path'), http = require('node:http')
const args = process.argv.slice(2)
const persist = args[args.indexOf('--persist-to') + 1]
fs.writeFileSync(path.join(persist, 'launch.json'), JSON.stringify({args, metrics: process.env.WRANGLER_SEND_METRICS}))
http.createServer((req, res) => { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({runtime: req.url === '/healthz' ? 'rust' : 'wrong'})) }).listen(Number(args[args.indexOf('--port') + 1]), '127.0.0.1')
`)
  let runtime
  try {
    runtime = await callingRuntime(root, port, artifacts)
    assert.equal(runtime.origin, `http://127.0.0.1:${port}`)
    const stores = fs.readdirSync(artifacts).filter(name => name.startsWith('isolated-storage-'))
    assert.equal(stores.length, 1)
    const persist = path.join(artifacts, stores[0])
    const { args, metrics } = JSON.parse(fs.readFileSync(path.join(persist, 'launch.json'), 'utf8'))
    assert.deepEqual(args.slice(0, 4), ['dev', '--config', 'wrangler.rust.toml', '--local'])
    assert.equal(args[args.indexOf('--persist-to') + 1], persist)
    assert.equal(args[args.indexOf('--ip') + 1], '127.0.0.1')
    for (const value of ['SUMMARY_AI_ENABLED:false', 'CALL_TURN_KEY_ID:', 'CALL_TURN_API_TOKEN:', 'CALL_STUN_URLS:stun:127.0.0.1:9']) assert.ok(args.includes(value))
    assert.equal(metrics, 'false')
  } finally { await runtime?.stop(); await runtime?.stop() }
  await assert.rejects(fetch(`http://127.0.0.1:${port}/healthz`, { signal: AbortSignal.timeout(1000) }))
})
