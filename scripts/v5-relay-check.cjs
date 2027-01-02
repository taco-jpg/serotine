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
  const { observe, pollWitness } = await import('./v5-witness.mjs')
  const migration = process.env.SEROTINE_V5_MIGRATION === '1'
  const bundle = buildSync({
    absWorkingDir: root, stdin: { contents: [
      'export * from "./lib/crypto.ts"', 'export * from "./lib/request-auth.ts"',
      'export * from "./lib/relay-client.ts"', 'export * from "./lib/v5/vault.ts"',
      'export { request } from "./lib/v5/directory.ts"', 'export { receiveId } from "./lib/v5/packets.ts"',
    ].join('\n'), resolveDir: root },
    define: { 'import.meta.url': JSON.stringify(require('node:url').pathToFileURL(path.join(root,'client-core/pkg/web/client.js')).href),
      __SEROTINE_V5_PREVIEW__: 'true', __SEROTINE_V5_MIGRATION__: JSON.stringify(migration),
      __SEROTINE_V5_WITNESS_KEYS__: JSON.stringify(trusted) },
    inject: [path.join(root, 'client-core/pkg/web/engine.mjs')], loader: { '.wasm': 'binary' },
    bundle: true, platform: 'node', format: 'cjs', write: false,
  })
  require('fake-indexeddb/auto')
  const values = new Map()
  const storage = { getItem: k => values.get(k) ?? null, setItem: (k,v) => values.set(k,v) }
  const location = new URL(origin)
  const request = globalThis.fetch, published = new Map()
  let lostChange, repeated = false
  const api = async (url, init) => {
    assert.equal(url, '/api/relay')
    const { action, data, proof } = JSON.parse(init.body)
    if (action === 'v5:publish') published.set(proof.publicKey, data)
    const response = await request(origin+url, { ...init, headers: { ...init.headers, Origin: origin } })
    if (migration && action === 'v5:change' && !repeated) {
      assert.ok(response.ok)
      if (!lostChange) {
        lostChange = { data, nonce: proof.nonce }
        await response.body.cancel()
        return new Response('Temporary upstream interruption', { status: 503 })
      }
      assert.deepEqual(data, lostChange.data)
      assert.notEqual(proof.nonce, lostChange.nonce)
      repeated = true
    }
    return response
  }
  const module = { exports: {} }
  new Function('module', 'exports', 'require', 'window', 'location', 'localStorage', 'fetch', bundle.outputFiles[0].text)(
    module, module.exports, require, { location, localStorage: storage, crypto, navigator }, location, storage, api)
  const client = module.exports
  const make = async (testUnavailable = false) => {
    const pair = await client.generateEncryptionKeyPair()
    const address = await client.exportPublicKeyToHex(pair.publicKey)
    const key = pair.privateKey, jwk = await client.exportKey(key)
    const proof = (action,data) => client.createRequestProof(action, data, jwk, address)
    if (migration) {
      await assert.rejects(client.request(key,'work',{after:''}), /Only configured witnesses/)
      await assert.rejects(client.request(key,'prepare',{witnesses:[...trusted].reverse()}), /Different migration settings/)
      const packet = { id: crypto.randomUUID(), recipientPubKey: address, encryptedData: JSON.stringify({ version:4, recipient:address }) }
      const refused = await client.storeEncryptedEvent(packet, await proof('event:send',packet))
      assert.equal(refused.success, false)
      assert.match(refused.error, /complete the v5 upgrade/)
      await assert.rejects(client.encryptForPeer('old', key, address), /Complete the v5 upgrade/)
      await client.prepareUpgrade(key)
      const first = await pollWitness(witnesses[0], origin)
      assert.equal(first.failed, 0)
      const stage = await client.request(key,'directory',{address})
      assert.equal(stage.changes.length,0)
      assert.equal(stage.witnesses.length,1)
      assert.equal(await client.needsMigration(address),true)
      if (testUnavailable) {
        await assert.rejects(client.linkV5(key), /Waiting for independent witnesses/)
        assert.equal(client.v5Required(address),false)
        assert.equal((await client.request(key, 'directory', {address})).changes.length,0)
        assert.equal((await pollWitness(witnesses[0], origin)).failed,0)
      }
      const second = await pollWitness(witnesses[1], origin)
      assert.equal(second.failed, 0)
    }
    let device
    if (migration) {
      const link = client.linkV5(key)
      for (let i = 0; i < 20; i++) {
        const roster = await client.request(key, 'directory', {address})
        if (roster.changes.length) break
        await new Promise(resolve => setTimeout(resolve, 250))
      }
      for (const dir of witnesses) assert.equal((await pollWitness(dir, origin)).failed, 0)
      device = await link
      assert.equal(await client.needsMigration(address),false)
    } else device = await client.linkV5(key)
    return { address, key, proof, device }
  }
  const a = await make(migration), b = await make()
  const { changes } = await client.request(a.key, 'directory', { address: a.address })
  if (migration) {
    assert.ok(repeated)
    assert.equal(changes.length, 1)
    process.stdout.write('PASS A lost enrollment acknowledgement retries with fresh proof and a single directory change\n')
  }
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
  if (!migration) {
    await assert.rejects(seal, /independent witnesses/)
    await observe(witnesses[0], origin, [a.address, b.address])
    await assert.rejects(seal, /independent witnesses/)
    await observe(witnesses[1], origin, [a.address, b.address])
  } else process.stdout.write("PASS Migration blocks v4 sends before enrollment, restricts work to pinned observers and confirms both rosters\n")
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
