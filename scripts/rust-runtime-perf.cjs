/** Bounded local HTTP probes; wall time is NOT Workers CPU time or isolate memory. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const { createHash } = require('node:crypto')
const { performance } = require('node:perf_hooks')

const common = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
}
const permissions = 'camera=(self), microphone=(self), geolocation=()'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const navigation = { accept: 'text/html', 'sec-fetch-mode': 'navigate' }
function localOrigin(value) {
  const url = new URL(value)
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname), 'Only an isolated loopback relay is permitted')
  assert.equal(url.pathname + url.search + url.hash, '/')
  assert.equal(url.username + url.password, '')
  return url
}
function summary(values) {
  assert.ok(values.length)
  const sorted = [...values].sort((a, b) => a - b)
  const percentile = p => Number(sorted[Math.ceil(p * sorted.length) - 1].toFixed(2))
  return { count: sorted.length, p50Ms: percentile(0.5), p95Ms: percentile(0.95), maxMs: percentile(1) }
}
// Stream the response into a digest, with a fixed deadline and byte cap. Do not
// follow redirects or let an asset path select another origin.
function probe(origin, pathname, { method = 'GET', headers = {}, body, cap = 1024 * 1024 } = {}) {
  const base = localOrigin(origin)
  assert.ok(pathname.startsWith('/') && !pathname.startsWith('//') && !pathname.includes('\\'))
  const url = new URL(pathname, base)
  assert.equal(url.origin, base.origin)
  const start = performance.now()
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? https : http).request(url, {
      method, headers: { 'accept-encoding': 'identity', ...headers, ...(body ? { 'content-length': body.length } : {}) },
      signal: AbortSignal.timeout(15_000),
    }, response => {
      const hash = createHash('sha256')
      const firstByteMs = performance.now() - start
      let bytes = 0
      response.on('data', chunk => {
        bytes += chunk.length
        if (bytes > cap) { response.destroy(new Error(`Response exceeded ${cap} bytes: ${pathname}`)); return }
        hash.update(chunk)
      })
      response.on('error', reject)
      response.on('end', () => resolve({ status: response.statusCode, headers: response.headers, bytes,
        sha256: hash.digest('hex'), firstByteMs, wallMs: performance.now() - start }))
    })
    request.on('error', reject)
    request.end(body)
  })
}
function checkHeaders(result, worker, api = false) {
  for (const [name, value] of Object.entries(common)) assert.equal(result.headers[name], value, name)
  if (worker || api) assert.equal(result.headers['permissions-policy'], permissions)
  if (api) {
    assert.match(result.headers['cache-control'] || '', /\bno-store\b/)
    assert.match(result.headers['content-type'] || '', /^application\/json\b/i)
  }
}
async function runRuntimeProbes({ origin, assetRoot, workerWasm, runtime, samples = 5 }) {
  localOrigin(origin)
  assert.ok(['worker', 'native'].includes(runtime))
  assert.ok(Number.isInteger(samples) && samples >= 1 && samples <= 10)
  const worker = runtime === 'worker'
  const manifest = JSON.parse(fs.readFileSync(path.join(assetRoot, 'asset-manifest.json'), 'utf8'))
  assert.equal(manifest.version, 1)
  const routes = []
  const gaps = []
  const index = fs.readFileSync(path.join(assetRoot, 'index.html'))
  const icon = fs.readFileSync(path.join(assetRoot, 'serotine-icon.svg'))
  const shell = { bytes: index.length, sha256: sha256(index) }
  const specs = [
    ['/', shell, /^text\/html\b/i, navigation],
    ['/login', shell, /^text\/html\b/i, navigation],
    ['/chat/communities', shell, /^text\/html\b/i, navigation],
    ['/serotine-icon.svg', { bytes: icon.length, sha256: sha256(icon) }, /^image\/svg\+xml\b/i, {}],
    [manifest.javascript, manifest.artifacts[manifest.javascript], /(?:java|ecma)script\b/i, {}],
    [manifest.css, manifest.artifacts[manifest.css], /^text\/css\b/i, {}],
  ]
  for (const [pathname, expected, contentType, headers] of specs) {
    assert.ok(expected && Number.isSafeInteger(expected.bytes) && expected.bytes >= 0 && expected.bytes <= 25 * 1024 * 1024)
    const times = [], ttfb = []
    for (let i = 0; i <= samples; i++) {
      const result = await probe(origin, pathname, { headers, cap: expected.bytes })
      assert.equal(result.status, 200, pathname)
      checkHeaders(result, worker)
      assert.match(result.headers['content-type'] || '', contentType, pathname)
      assert.equal(result.bytes, expected.bytes, pathname)
      assert.equal(result.sha256, expected.sha256, pathname)
      if (i === 0) {
        routes.push({ pathname, bytes: result.bytes, firstPostReadinessMs: Number(result.wallMs.toFixed(2)),
          cacheControl: result.headers['cache-control'] || null, permissionsPolicy: result.headers['permissions-policy'] || null })
        if (result.headers['permissions-policy'] !== permissions) gaps.push(`${pathname}: Permissions-Policy differs from Worker`)
      } else { times.push(result.wallMs); ttfb.push(result.firstByteMs) }
    }
    Object.assign(routes.at(-1), { warmWall: summary(times), warmHeaders: summary(ttfb) })
  }
  const apiHeaders = { origin: localOrigin(origin).origin, 'content-type': 'application/json', 'x-serotine-events': '1' }
  for (const [pathname, method, headers, body, status] of [
    ['/api/nonexistent-perf-probe', 'GET', {}, undefined, 404],
    ['/api/relay', 'GET', {}, undefined, 405],
    ['/api/relay', 'POST', { ...apiHeaders, origin: 'https://invalid.example' }, Buffer.from('{}'), 403],
    ['/api/relay', 'POST', apiHeaders, Buffer.alloc(160 * 1024 + 1, 32), 413],
  ]) {
    const result = await probe(origin, pathname, { method, headers, body, cap: 16 * 1024 })
    assert.equal(result.status, status, pathname)
    checkHeaders(result, worker, true)
  }
  // Record this known baseline difference rather than change routing in a test-only PR.
  const bareApi = await probe(origin, '/api', { headers: navigation, cap: Math.max(index.length, 16 * 1024) })
  if (bareApi.status !== 404 || !/^application\/json\b/i.test(bareApi.headers['content-type'] || '')) gaps.push('/api: not a JSON 404')
  return { runtime, metric: 'local HTTP wall time only', samplesPerRoute: samples,
    workerWasmBytes: workerWasm ? fs.statSync(workerWasm).size : null,
    browserArtifactBytes: Object.values(manifest.artifacts).reduce((sum, item) => sum + item.bytes, 0),
    routes, bareApiStatus: bareApi.status, parityGaps: gaps }
}
module.exports = { localOrigin, probe, runRuntimeProbes, summary }
