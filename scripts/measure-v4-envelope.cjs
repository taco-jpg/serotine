// Opt-in, synthetic local benchmark. Never contacts production.
const assert = require('node:assert/strict')
const path = require('node:path')
const os = require('node:os')
const { test } = require('node:test')
const { performance } = require('node:perf_hooks')
const esbuild = require('esbuild')
const { harness, root, origin } = require('../tests/support/lifecycle-harness.cjs')

const source = esbuild.buildSync({
  absWorkingDir: root,
  stdin: { resolveDir: root, contents: [
    'export * from "./lib/crypto"', 'export * from "./lib/identity"',
    'export * from "./lib/pq-peer"',
  ].join('\n') },
  bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', write: false,
}).outputFiles[0].text

const stats = samples => {
  const sorted = samples.slice().sort((a, b) => a - b)
  const q = p => sorted[Math.ceil(p * sorted.length) - 1]
  return { median: q(0.5), p95: q(0.95), min: sorted[0], max: sorted.at(-1) }
}

test('measure existing v4 envelope with isolated clients and local relay', async t => {
  const h = harness(t)
  const { POST } = h.load(path.join(root, 'app/api/relay/route.ts'))
  let requests = 0
  async function client() {
    const storage = new Map(), mod = { exports: {} }
    const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
    async function fetch(url, init) {
      assert.equal(url, '/api/relay')
      requests++
      return POST(new Request(origin + '/api/relay', { method: 'POST', headers: { 'content-type': 'application/json' }, body: init.body }))
    }
    new Function('module', 'exports', 'localStorage', 'window', 'fetch', source)(mod, mod.exports, localStorage, new EventTarget(), fetch)
    const api = mod.exports
    const identity = await api.createIdentity()
    const key = await api.importKey(identity.privateKey, 'encryption', 'private')
    await api.enrollDevice(key)
    return { api, key, address: identity.publicKey }
  }
  const iterations = Number(process.env.SEROTINE_BENCH_ITERATIONS ?? 50)
  assert.ok(Number.isSafeInteger(iterations) && iterations >= 5 && iterations <= 1000)
  const a = await client(), b = await client(), results = []
  for (const size of [1, 64, 1024, 8192]) {
    const plain = 'x'.repeat(size), sealMs = [], incomingMs = [], outgoingMs = [], packetBytes = []
    for (let i = -5; i < iterations; i++) {
      const start = performance.now()
      const packet = await a.api.encryptForPeer(plain, a.key, b.address)
      const sealed = performance.now()
      const incoming = await b.api.decryptFromPeer(packet, b.key, a.address, 'incoming')
      const received = performance.now()
      const outgoing = await a.api.decryptFromPeer(packet, a.key, b.address, 'outgoing')
      const done = performance.now()
      assert.equal(incoming, plain)
      assert.equal(outgoing, plain)
      if (i >= 0) {
        sealMs.push(sealed - start)
        incomingMs.push(received - sealed)
        outgoingMs.push(done - received)
        packetBytes.push(Buffer.byteLength(packet))
      }
    }
    results.push({ plaintextBytes: size, iterations, sealMs: stats(sealMs), incomingMs: stats(incomingMs), outgoingMs: stats(outgoingMs), packetBytes: stats(packetBytes) })
  }
  console.log(JSON.stringify({ protocol: 'v4', node: process.version, platform: process.platform, arch: process.arch, cpu: os.cpus()[0]?.model, requests, results }, null, 2))
})
