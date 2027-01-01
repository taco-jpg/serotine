const test = require('node:test')
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const { randomBytes, createHash, generateKeyPairSync, sign, randomUUID } = require('node:crypto')

const encoded = tuple => Buffer.from(JSON.stringify(tuple))
function signer() {
  const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const { x, y } = pair.publicKey.export({ format: 'jwk' })
  const publicKey = '04' + Buffer.from(x, 'base64url').toString('hex') + Buffer.from(y, 'base64url').toString('hex')
  const signature = data => sign('sha256', data, { key: pair.privateKey, dsaEncoding: 'ieee-p1363' })
  return { publicKey, signature }
}
const hash = b => createHash('sha256').update(b).digest('hex')

test('a migration build requires distinct, valid public points and enables v5 without the test flag', () => {
  const { spawnSync } = require('node:child_process')
  const build = keys => spawnSync(process.env.CARGO || 'cargo',
    ['run', '--quiet', '--locked', '-p', 'serotine-build', '--', 'mode'],
  { env:{ ...process.env, SEROTINE_V5_MIGRATION:'1', SEROTINE_V5_PREVIEW:'0', SEROTINE_V5_WITNESS_KEYS:keys } })
  const a = signer().publicKey, b = signer().publicKey
  const result = build([a,b].join(','))
  assert.equal(result.status, 0, result.stderr.toString())
  assert.deepEqual(JSON.parse(result.stdout.toString()), { preview: true, migration: true, witnesses: 2 })
  for (const list of [[],[a],[a,a],[a,'04'+'0'.repeat(128)]]) assert.equal(build(list.join(',')).status, 1)
})
const source = buildSync({ entryPoints: ['lib/v5/witness.ts'], bundle: true, platform: 'node', format: 'cjs', write: false })
const compiled = { exports: {} }
new Function('module', 'exports', 'require', source.outputFiles[0].text)(compiled, compiled.exports, require)
const { verifyWitnesses } = compiled.exports

test('preview receipts bind the exact directory head, account, revision and key material with a fresh distinct majority', async () => {
  const a = signer(), b = signer(), c = signer()
  const trusted = [a.publicKey, b.publicKey, c.publicKey]
  const data = { address: signer().publicKey, revision: 1, head: '2'.repeat(64), binding: '3'.repeat(128) }
  function proof(w, timestamp = Date.now()) {
    const nonce = randomUUID(), publicKey = w.publicKey
    const signature = w.signature(encoded(['serotine:request:v2', 'v5:attest', publicKey, timestamp, nonce, data])).toString('hex')
    return JSON.stringify({ publicKey, timestamp, nonce, signature })
  }
  const first = proof(a), second = proof(b)
  assert.equal(await verifyWitnesses(data, [first, second], trusted), true)
  for (const other of [first, proof(a), proof(signer()), proof(b, Date.now() - 65000), proof(b, Date.now() + 65000), '']) {
    assert.equal(await verifyWitnesses(data, [first, other], trusted), false)
  }
  for (const change of [{ address: a.publicKey }, { revision: 2 }, { head: '1'.repeat(64) }, { binding: '4'.repeat(128) }]) {
    assert.equal(await verifyWitnesses({ ...data, ...change }, [first, second], trusted), false)
  }
})

test('observer requires both signatures, an unbroken history and a consistent checkpoint across restarts', async () => {
  const { ml_dsa87 } = await import('@noble/post-quantum/ml-dsa.js')
  const { validateHistory } = await import('../scripts/v5-witness.mjs')
  const root = signer(), address = root.publicKey, pq = ml_dsa87.keygen()
  const kem = randomBytes(1665).toString('base64'), verification = Buffer.from(pq.publicKey).toString('base64')
  const suite = 'Serotine-v4/ML-KEM-1024-P384/HKDF-SHA512/A256KW/A256GCM/ML-DSA-87/ECDSA-P256'
  const binding = root.signature(encoded([suite, 'address binding', address, kem, verification])).toString('base64')
  const bundle = { address, kem, verification, binding }
  const device = randomBytes(33)
  function entry(revision, previous, op, key) {
    const identity = key.toString('base64'), device = hash(key)
    const data = encoded(['Serotine-V5-Directory', address, revision, previous, op, device, identity])
    return JSON.stringify({ revision, previous, op, device, identity, signature: root.signature(data).toString('hex'),
      pqSignature: Buffer.from(ml_dsa87.sign(data, pq.secretKey)).toString('base64') })
  }
  const first = entry(1, '0'.repeat(64), 'add', device)
  const pin = validateHistory(address, bundle, [first])
  const second = entry(2, pin.head, 'revoke', device)
  const latest = validateHistory(address, bundle, [first, second], pin)
  assert.equal(latest.revision, 2)
  assert.throws(() => validateHistory(address, bundle, [first], latest))
  assert.throws(() => validateHistory(address, bundle, [entry(1, '0'.repeat(64), 'add', randomBytes(33))], pin))
  assert.throws(() => validateHistory(address, bundle, [first, second, entry(3, latest.head, 'add', device)], latest))
  for (const bad of [{ signature: '0'.repeat(128) }, { pqSignature: Buffer.alloc(4627).toString('base64') }]) {
    assert.throws(() => validateHistory(address, bundle, [JSON.stringify({ ...JSON.parse(first), ...bad })]))
  }
})

test('observer uses fresh nonces for transient reads and stops immediately on a refusal', async t => {
  const http = require('node:http')
  const fs = require('node:fs')
  const path = require('node:path')
  const { initWitness, observe } = await import('../scripts/v5-witness.mjs')
  const tmp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'v5-read-test-'))
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }))
  const dir = path.join(tmp, 'observer')
  initWitness(dir)
  const attempts = []
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const { action, proof } = JSON.parse(Buffer.concat(chunks).toString())
    attempts.push([action, proof.nonce])
    res.writeHead(attempts.length === 1 ? 503 : 403, { 'Content-Type': 'application/json' })
    res.end('{"success":false}')
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  await assert.rejects(observe(dir, 'http://127.0.0.1:' + server.address().port, [signer().publicKey]), /keys:read refused \(403\)/)
  assert.deepEqual(attempts.map(row => row[0]), ['keys:read', 'keys:read'])
  assert.notEqual(attempts[0][1], attempts[1][1])
})
