/** Isolated protocol checks, independent of browser rendering and navigation.
 * Uses the real Wasm, WebCrypto, relay and vault code with in-memory IndexedDB. */
const assert = require('node:assert/strict')
const { buildSync } = require('esbuild')
const path = require('node:path')
const root = path.resolve(__dirname, '..')

module.exports = async function checkRelay(origin) {
  assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
  const witnesses = JSON.parse(process.env.SEROTINE_TEST_WITNESSES || '[]')
  const trusted = (process.env.SEROTINE_V5_WITNESS_KEYS || '').split(',').filter(Boolean)
  assert.ok(witnesses.length === 2 && trusted.length === 2, 'The test needs two synthetic observers')
  const { observe } = await import('./v5-witness.mjs')
  const bundle = buildSync({
    absWorkingDir: root, stdin: { contents: [
      'export * from "./lib/crypto.ts"', 'export * from "./lib/request-auth.ts"',
      'export * from "./lib/relay-client.ts"', 'export * from "./lib/v5/vault.ts"',
      'export { request } from "./lib/v5/directory.ts"', 'export { receiveId } from "./lib/v5/packets.ts"',
    ].join('\n'), resolveDir: root },
    define: { 'import.meta.url': JSON.stringify(require('node:url').pathToFileURL(path.join(root,'client-core/pkg/web/client.js')).href),
      __SEROTINE_V5_PREVIEW__: 'true', __SEROTINE_V5_WITNESS_KEYS__: JSON.stringify(trusted) },
    inject: [path.join(root, 'client-core/pkg/web/engine.mjs')], loader: { '.wasm': 'binary' },
    bundle: true, platform: 'node', format: 'cjs', write: false,
  })
  require('fake-indexeddb/auto')
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) }
  const location = new URL(origin)
  const request = globalThis.fetch, published = new Map()
  const api = (url, init) => {
    assert.equal(url, '/api/relay')
    const { action, data, proof } = JSON.parse(init.body)
    if (action === 'v5:publish') published.set(proof.publicKey, data)
    return request(origin+url, { ...init, headers: { ...init.headers, Origin: origin } })
  }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'location', 'localStorage', 'fetch', bundle.outputFiles[0].text)(
    module, module.exports, require, { location, localStorage: storage, crypto, navigator }, location, storage, api)
  const client = module.exports
  const make = async () => {
    const pair = await client.generateEncryptionKeyPair()
    const address = await client.exportPublicKeyToHex(pair.publicKey)
    const key = pair.privateKey, jwk = await client.exportKey(key)
    const proof = (action,data) => client.createRequestProof(action, data, jwk, address)
    const device = await client.linkV5(key)
    return { address, key, proof, device }
  }
  const a = await make(), b = await make()
  const { changes } = await client.request(a.key, 'directory', { address: a.address })
  const entry = JSON.parse(changes[0])
  const invalid = Buffer.alloc(4627).toString('base64')
  // A new valid request signature cannot replace the PQ signature on the
  // embedded directory change or offer, even on an idempotent retry.
  await assert.rejects(() => client.request(a.key, 'change', { ...entry, pqSignature: invalid }), /Invalid v5 request/)
  const publication = published.get(b.address)
  await assert.rejects(() => client.request(b.key, 'publish', {
    device: b.device, keys: [{ ...publication.keys[0], pqSignature: invalid }],
  }), /Invalid v5 request/)
  const id = crypto.randomUUID(), plain = 'synthetic-' + id
  const seal = () => client.encryptForPeer(plain, a.key, b.address, id)
  await assert.rejects(seal, /independent witnesses/)
  await observe(witnesses[0], origin, [a.address, b.address])
  await assert.rejects(seal, /independent witnesses/)
  await observe(witnesses[1], origin, [a.address, b.address])
  const { openDB } = require('idb')
  const db = await openDB('serotine-v5:' + a.address)
  const prior = await db.get('state','head')
  const encryptedData = await seal()
  assert.equal(encryptedData.includes(plain), false)
  const available = async () => (await client.request(b.key, 'status', { device: b.device })).available
  const before = await available()
  assert.equal(before, publication.keys.length - 1)
  await client.request(b.key, 'publish', publication)
  assert.equal(await available(), before)
  assert.equal(await seal() === encryptedData, true)
  await assert.rejects(() => client.encryptForPeer('changed', a.key, b.address, id), /different content/)
  const data = { id, recipientPubKey: b.address, encryptedData }
  const post = async d => client.storeEncryptedEvent(d, await a.proof('event:send',d))
  const downgrade = { ...data, encryptedData: JSON.stringify({ version:4, recipient:b.address }) }
  assert.equal((await post(downgrade)).success, false)
  const partial = { ...data, encryptedData: JSON.stringify({ ...JSON.parse(encryptedData), targets:[] }) }
  assert.equal((await post(partial)).success, false)
  assert.equal((await post(data)).success, true)
  assert.equal((await post(data)).success, true)
  const query = { after:0 }
  const feed = await client.getEventFeed(query, await b.proof('event:sync',query))
  assert.equal(feed.messages.length, 1)
  const open = () => client.decryptFromPeer(feed.messages[0].encryptedData, b.key, a.address, 'incoming', id)
  assert.equal(await open() === plain, true)
  assert.equal(await open() === plain, true)
  await client.releaseV5(b.address,client.receiveId(a.address,b.address,id))
  await assert.rejects(open)
  await db.put('state',prior,'head')
  await assert.rejects(() => client.manageV5(a.key), /behind the relay/)
  db.close()
  process.stdout.write('PASS Wasm exchange, dual signatures, prekey reuse prevention, witness quorum, downgrade and incomplete roster refusal, exact retries, replay and rollback checks\n')
}
