/** Compare the actual compiled Worker in local workerd, with a test-only
 * invocation marker. No network except the existing isolated loopback runner. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { probe, summary } = require('./rust-runtime-perf.cjs')

async function compareAssetRouting({ root, artifacts, start, stop, getOrigin, signedSync }) {
  const config = fs.readFileSync(path.join(root, 'wrangler.rust.toml'), 'utf8')
  const client = path.join(root, 'dist/client')
  const worker = path.join(root, 'dist/worker')
  const manifest = JSON.parse(fs.readFileSync(path.join(client, 'asset-manifest.json'), 'utf8'))
  const shim = path.join(worker, 'lane4-routing-test.mjs')
  const marker = 'x-serotine-test-worker'
  const candidateAssets = fs.mkdtempSync(path.join(artifacts, 'routing-candidate-assets-'))
  const candidateConfig = path.join(artifacts, 'routing-candidate.toml')
  const baselineConfig = path.join(artifacts, 'routing-baseline.toml')
  const candidates = [manifest.javascript, manifest.css]
  for (const asset of candidates) assert.match(asset, /^\/assets\//)
  // The shim is only used by these two local processes; normal smoke uses index.js.
  fs.writeFileSync(shim, `import worker from './index.js';
export { RelayRealtimeStore, CallSignalingHub } from './index.js';
export default { async fetch(request, ...rest) {
  // The assets service answers a POST without reading it. Local workerd can then
  // drop the connection, and wrangler exits, so read the body before passing it on.
  if (request.body) request = new Request(request, { body: await request.arrayBuffer() });
  const response = await worker.fetch(request, ...rest);
  const headers = new Headers(response.headers);
  headers.set('${marker}', '1');
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}, scheduled: worker.scheduled };\n`, { flag: 'wx' })
  const absolute = config.replace('main = "dist/worker/index.js"', 'main = ' + JSON.stringify(shim))
  assert.notEqual(absolute, config)
  // Production and ordinary smoke remain on the original Worker-first config.
  assert.match(absolute, /^run_worker_first = true$/m)
  const writeConfig = (filename, value, directory) => fs.writeFileSync(filename, value.replace('directory = "dist/client"', 'directory = ' + JSON.stringify(directory)))
  const baseline = absolute
  const candidate = absolute.replace('run_worker_first = true', 'run_worker_first = ["/*", "!/assets/*"]')
    .replace('"global_fetch_strictly_public"]', '"global_fetch_strictly_public", "assets_navigation_has_no_effect"]')
  assert.notEqual(candidate, baseline)
  const nav = { accept: 'text/html', 'sec-fetch-mode': 'navigate' }
  const retainedHeaders = ['content-type', 'cache-control', 'etag', 'location', 'content-range',
    'x-content-type-options', 'referrer-policy', 'x-frame-options', 'permissions-policy',
    'content-security-policy', 'content-security-policy-report-only']
  const specs = [
    ...candidates.map(pathname => ({ pathname, bypass: true })),
    { pathname: candidates[0], method: 'HEAD', status: 200 },
    { pathname: candidates[0], headers: { range: 'bytes=0-31' } },
    { pathname: candidates[0], headers: { range: 'bytes=999999999-1000000000' } },
    { pathname: candidates[0] + '?lane4=1', bypass: true },
    { pathname: candidates[0], headers: { authorization: 'Bearer synthetic-cache-probe' } },
    { pathname: candidates[0], method: 'POST', body: Buffer.from('synthetic') },
    { pathname: '/', headers: nav, worker: true },
    { pathname: '/login', headers: nav, worker: true },
    { pathname: '/chat/communities', headers: nav, worker: true },
    { pathname: '/chat/not-an-address', headers: nav, worker: true },
    { pathname: '/assets/missing-lane4-probe.js', worker: true },
    { pathname: '/assets/missing-lane4-probe.js', headers: nav, worker: true },
    { pathname: '/serotine-icon.svg', worker: true },
    { pathname: '/api', headers: nav, worker: true },
    { pathname: '/api/nonexistent-perf-probe', headers: nav, worker: true, status: 404 },
    { pathname: '/api/relay', headers: nav, worker: true, status: 405 },
    { pathname: '/api/relay', method: 'POST', headers: { origin: 'https://invalid.example', 'content-type': 'application/json' }, body: Buffer.from('{}'), worker: true, status: 403 },
    { pathname: '/api/relay', method: 'POST', headers: { 'content-type': 'application/json', 'x-serotine-events': '1' }, body: Buffer.alloc(160 * 1024 + 1, 32), worker: true, status: 413 },
    { pathname: '/api/calls/socket', headers: nav, worker: true },
    { pathname: '/healthz', headers: nav, worker: true, status: 200 },
  ]
  const cap = 25 * 1024 * 1024
  const snapshot = (pathname, method, value) => ({ pathname, method, status: value.status, bytes: value.bytes, sha256: value.sha256,
    headers: Object.fromEntries(retainedHeaders.map(name => [name, value.headers[name] ?? null])), invoked: value.headers[marker] === '1' })
  const count = values => values.filter(value => value.headers[marker] === '1').length
  async function collect(configPath, candidate) {
    await start(false, configPath)
    const origin = getOrigin()
    const snapshots = [], timings = []
    for (const spec of specs) {
      const value = await probe(origin, spec.pathname, { ...spec, cap })
      const invoked = value.headers[marker] === '1'
      if (!candidate || spec.worker) assert.ok(invoked, `${spec.pathname}: Worker was skipped`)
      if (candidate && spec.bypass) assert.ok(!invoked, `${spec.pathname}: Worker was invoked`)
      if (spec.status) assert.equal(value.status, spec.status, spec.pathname)
      snapshots.push(snapshot(spec.pathname, spec.method || 'GET', value))
    }
    for (const pathname of candidates) {
      const first = await probe(origin, pathname, { cap })
      if (first.headers.etag) {
        const conditional = await probe(origin, pathname, { headers: { 'if-none-match': first.headers.etag }, cap })
        snapshots.push(snapshot(pathname, 'conditional GET', conditional))
      }
      const values = []
      for (let i = 0; i < 5; i++) {
        const value = await probe(origin, pathname, { cap })
        assert.equal(value.status, 200)
        assert.equal(value.headers[marker] === '1', !candidate)
        values.push(value)
      }
      timings.push({ pathname, requests: values.length, invocations: count(values), wall: summary(values.map(value => value.wallMs)) })
    }
    const sync = async () => {
      const result = await signedSync()
      assert.equal(result.status, 200)
      assert.equal(result.headers[marker], '1', 'Signed API sync must always invoke the Worker')
      assert.match(result.headers['cache-control'], /\bno-store\b/)
      snapshots.push(snapshot('/api/relay', 'signed empty sync', result))
      return result
    }
    const cold = await sync()
    const idle = []
    for (let i = 0; i < 5; i++) idle.push(await sync())
    const burst = []
    const waveTimes = []
    // Three fixed waves, at most four requests in flight (two assets + two signed syncs).
    for (let i = 0; i < 3; i++) {
      const began = performance.now()
      const wave = await Promise.all([...candidates.map(async pathname => {
        const result = await probe(origin, pathname, { cap })
        assert.equal(result.status, 200)
        assert.equal(result.headers[marker] === '1', !candidate)
        assert.equal(result.bytes, manifest.artifacts[pathname].bytes)
        assert.equal(result.sha256, manifest.artifacts[pathname].sha256)
        return result
      }), sync(), sync()])
      burst.push(...wave)
      waveTimes.push(performance.now() - began)
    }
    const idleReport = { firstMs: Number(cold.wallMs.toFixed(2)), requests: idle.length, invocations: count(idle), wall: summary(idle.map(value => value.wallMs)) }
    const burstReport = { waves: 3, maxConcurrent: 4, requests: burst.length, invocations: count(burst), wall: summary(burst.map(value => value.wallMs)), waveWall: summary(waveTimes) }
    return { snapshots, timings, idle: idleReport, burst: burstReport }
  }
  try {
    fs.cpSync(client, candidateAssets, { recursive: true })
    fs.writeFileSync(path.join(candidateAssets, '_headers'), [
      '/assets/*',
      '  X-Content-Type-Options: nosniff',
      '  Referrer-Policy: no-referrer',
      '  X-Frame-Options: DENY',
      '  Permissions-Policy: camera=(self), microphone=(self), geolocation=()',
      '',
    ].join('\n'))
    writeConfig(baselineConfig, baseline, client)
    writeConfig(candidateConfig, candidate, candidateAssets)
    const before = await collect(baselineConfig, false)
    await stop()
    let after
    try {
      after = await collect(candidateConfig, true)
    } catch (error) {
      // This exact rejected experiment was observed in real workerd CI
      // (52994957110). Keep its strict assertion and record the rejection.
      // Other errors still fail the job. The production candidate is reverted.
      if (error?.code !== 'ERR_ASSERTION' || error.message !== '/assets/missing-lane4-probe.js: Worker was skipped') throw error
      const report = { status: 'rejected', reason: error.message, productionRouting: 'worker-first',
        metric: 'actual local workerd invocation marker and wall time; not Cloudflare CPU/memory', before }
      fs.writeFileSync(path.join(artifacts, 'asset-routing-comparison.json'), JSON.stringify(report, null, 2) + '\n')
      console.warn('Asset-first candidate REJECTED:', report.reason)
      return report
    }
    const comparable = ({ invoked, ...rest }) => rest
    const report = { status: 'qualified-local-only', productionRouting: 'worker-first', metric: 'actual local workerd invocation marker and wall time; not Cloudflare CPU/memory', before, after,
      eliminated: { sequentialAssets: before.timings.reduce((n, item) => n + item.invocations, 0) - after.timings.reduce((n, item) => n + item.invocations, 0),
        idle: before.idle.invocations - after.idle.invocations, burst: before.burst.invocations - after.burst.invocations } }
    assert.deepEqual(after.snapshots.map(comparable), before.snapshots.map(comparable), 'candidate must preserve bytes, routing and security/cache headers')
    assert.deepEqual(report.eliminated, { sequentialAssets: 10, idle: 0, burst: 6 })
    fs.writeFileSync(path.join(artifacts, 'asset-routing-comparison.json'), JSON.stringify(report, null, 2) + '\n')
    console.log('Local asset routing comparison:', JSON.stringify({ before: { timings: before.timings, idle: before.idle, burst: before.burst }, after: { timings: after.timings, idle: after.idle, burst: after.burst }, eliminated: report.eliminated }))
    return report
  } finally {
    await stop()
    fs.rmSync(shim, { force: true })
    fs.rmSync(candidateConfig, { force: true })
    fs.rmSync(baselineConfig, { force: true })
    fs.rmSync(candidateAssets, { recursive: true, force: true })
  }
}
module.exports = { compareAssetRouting }
