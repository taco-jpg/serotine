const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { once } = require('node:events')
const { createHash } = require('node:crypto')
const { runRuntimeProbes, localOrigin, probe, summary } = require('../scripts/rust-runtime-perf.cjs')

const hash = body => ({ bytes: Buffer.byteLength(body), sha256: createHash('sha256').update(body).digest('hex') })
async function fixture(t, fault) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-perf-test-'))
  const bodies = { '/index.html': '<html>Serotine</html>', '/serotine-icon.svg': '<svg/>', '/assets/app.js': 'export {}', '/assets/app.css': 'body {}' }
  for (const [name, body] of Object.entries(bodies)) {
    const file = path.join(root, name.slice(1))
    fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, body)
  }
  fs.writeFileSync(path.join(root, 'asset-manifest.json'), JSON.stringify({ version: 1, javascript: '/assets/app.js', css: '/assets/app.css', artifacts: { '/assets/app.js': hash(bodies['/assets/app.js']), '/assets/app.css': hash(bodies['/assets/app.css']) } }))
  const server = http.createServer((req, res) => {
    const security = { 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'permissions-policy': 'camera=(self), microphone=(self), geolocation=()' }
    if (fault === 'header') delete security['x-frame-options']
    req.resume()
    if (req.url.startsWith('/api')) {
      const status = req.url !== '/api/relay' ? 404 : req.method === 'GET' ? 405 : req.headers.origin === 'https://invalid.example' ? 403 : 413
      res.writeHead(status, { ...security, 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end('{}'); return
    }
    const name = bodies[req.url] ? req.url : '/index.html'
    const contentType = name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : name.endsWith('.svg') ? 'image/svg+xml' : 'text/html'
    res.writeHead(200, { ...security, 'content-type': contentType })
    res.end(fault === 'body' && name.endsWith('.js') ? 'export {x' : bodies[name])
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); fs.rmSync(root, { recursive: true, force: true }) })
  return { origin: `http://127.0.0.1:${server.address().port}`, assetRoot: root, runtime: 'worker', samples: 1 }
}
test('local-only origin, bounded percentiles and sample counts', () => {
  for (const origin of ['https://example.com', 'http://127.0.0.1@evil.example', 'http://127.0.0.1/x', 'http://localhost/?q=1']) assert.throws(() => localOrigin(origin))
  assert.deepEqual(summary([7, 1, 3, 2, 5]), { count: 5, p50Ms: 3, p95Ms: 7, maxMs: 7 })
})
test('real loopback fixture exercises the report and API policy', async t => {
  const opts = await fixture(t)
  const result = await runRuntimeProbes(opts)
  assert.equal(result.routes.length, 6)
  assert.equal(result.routes[0].warmWall.count, 1)
  assert.deepEqual(result.parityGaps, [])
  await assert.rejects(runRuntimeProbes({ ...opts, samples: 11 }))
  await assert.rejects(probe(opts.origin, '/', { cap: 1 }), /Response exceeded/)
})
test('missing security header fails', async t => {
  await assert.rejects(runRuntimeProbes(await fixture(t, 'header')), /x-frame-options/)
})
test('same-size corrupt asset fails digest check', async t => {
  await assert.rejects(runRuntimeProbes(await fixture(t, 'body')), /\/assets\/app.js/)
})
