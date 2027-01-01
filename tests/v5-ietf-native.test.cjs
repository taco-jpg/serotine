const { test } = require('node:test')
const assert = require('node:assert/strict')

test('experimental native crypto candidates round-trip and reject tampering', async () => {
  const { nativeProbes } = await import('../experiments/protocol-v5/native-probes.mjs')
  const results = await nativeProbes()
  assert.deepEqual(results.map(x => x.id), ['P-384', 'P-521', 'X448', 'X25519', 'SHA-512', 'HKDF-SHA-512', 'AES-256-GCM'])
  assert.ok(results.every(x => x.status === 'passed-smoke' && Number.isFinite(x.elapsedMs)))
})
