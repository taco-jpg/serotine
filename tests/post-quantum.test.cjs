/* Separate client module instances, actual WebCrypto and noble, HTTP route and SQLite. */
const assert = require('node:assert/strict')
const path = require('node:path')
const { test } = require('node:test')
const esbuild = require('esbuild')
const { harness, root, origin } = require('./support/lifecycle-harness.cjs')

const clientSource = esbuild.buildSync({
  absWorkingDir: root, stdin: { resolveDir: root, contents: [
    'export * from "./lib/crypto"', 'export * from "./lib/identity"',
    'export * from "./lib/pq-peer"', 'export * from "./lib/pq-public"',
    'export * from "./lib/protocol"', 'export * from "./lib/request-auth"',
  ].join('\n') }, bundle: true, platform: 'browser', format: 'cjs', target: 'es2022', write: false,
}).outputFiles[0].text

function network(t) {
  const h = harness(t)
  const { POST } = h.load(path.join(root, 'app/api/relay/route.ts'))
  const requests = []
  async function send(body) {
    requests.push(body)
    return POST(new Request(origin + '/api/relay', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }))
  }
  async function client(backup, transform, legacyIdentity) {
    const storage = new Map(), mod = { exports: {} }
    const localStorage = { getItem: k => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, v), removeItem: k => storage.delete(k) }
    async function fetch(url, init) {
      assert.equal(url, '/api/relay')
      const body = JSON.parse(init.body), response = await send(body)
      return transform ? transform(body, response) : response
    }
    new Function('module', 'exports', 'localStorage', 'window', 'fetch', clientSource)(mod, mod.exports, localStorage, new EventTarget(), fetch)
    const api = mod.exports
    if (legacyIdentity) storage.set('serotine_identity_v2', JSON.stringify(legacyIdentity))
    const identity = legacyIdentity ? await api.loadIdentity() : backup ? await api.restoreIdentityBackup(backup, 'encrypted transfer password') : await api.createIdentity()
    const key = await api.importKey(identity.privateKey, 'encryption', 'private')
    return { api, identity, key, address: identity.publicKey, storage, localStorage, enroll: () => api.enrollDevice(key),
      send: (peer, msg) => api.encryptForPeer(msg, key, peer.address),
      read: (peer, packet, direction = 'incoming') => api.decryptFromPeer(packet, key, peer.address, direction) }
  }
  return { ...h, client, requests, send }
}
const corrupt = value => (value.startsWith('A') ? 'B' : 'A') + value.slice(1)

test('two isolated clients, self-chat and a restored sender use fresh dual-signed hybrid packets', async t => {
  const h = network(t), alice = await h.client(), bob = await h.client()
  await Promise.all([alice.enroll(), alice.enroll(), bob.enroll()])
  const text = 'Private message 🎵'
  const first = await alice.send(bob, text), second = await alice.send(bob, text)
  assert.equal(first.includes(text), false)
  assert.equal(h.requests.filter(x => x.action === 'keys:publish').length, 2)
  assert.equal(h.requests.filter(x => x.action === 'keys:read').length, 1)
  const p = JSON.parse(first), q = JSON.parse(second)
  assert.equal(p.version, 4)
  assert.match(p.suite, /ML-KEM-1024-P384.*A256GCM.*ML-DSA-87/)
  assert.equal(Buffer.byteLength(first) - p.ciphertext.length <= alice.api.PQ_PACKET_OVERHEAD, true)
  assert.equal(Buffer.from(p.pqSignature, 'base64').length, 4627)
  for (const slot of ['to', 'sent']) {
    assert.equal(Buffer.from(p[slot].encapsulation, 'base64').length, 1665)
    assert.notEqual(p[slot].encapsulation, q[slot].encapsulation)
    assert.notEqual(p[slot].wrapped, q[slot].wrapped)
  }
  for (const field of ['iv', 'ciphertext', 'signature', 'pqSignature']) assert.notEqual(p[field], q[field])
  assert.equal(await bob.read(alice, first), text)
  assert.equal(await alice.read(bob, first, 'outgoing'), text)
  await assert.rejects(alice.read(bob, first, 'incoming'))
  await assert.rejects(bob.read(alice, first, 'outgoing'))
  assert.equal(await alice.read(alice, await alice.send(alice, text)), text)
  const backup = await alice.api.exportIdentityBackup(alice.identity, 'encrypted transfer password')
  const linked = await h.client(backup)
  await linked.enroll()
  assert.equal(await linked.read(bob, first, 'outgoing'), text)
  assert.equal(await linked.read(bob, await bob.send(alice, 'reply')), 'reply')
  const visible = JSON.stringify([first, backup, h.requests, h.sqlite.prepare('SELECT * FROM PeerEncryptionKey').all()])
  for (const { identity } of [alice, bob]) {
    for (const secret of [identity.privateKey.d, identity.privateKey.serotinePQ]) assert.equal(visible.includes(secret), false)
  }
})

test('authentication covers both wraps, every routing field, ciphertext and both signatures with no downgrade', async t => {
  const h = network(t), a = await h.client(), b = await h.client(), other = await h.client()
  await b.enroll()
  const original = await a.send(b, 'sealed'), p = JSON.parse(original)
  const altered = [{ version: 3 }, { suite: 'legacy' }, { extra: 1 }, { recipient: other.address }, { recipientId: '0'.repeat(128) }]
  for (const field of ['signature', 'pqSignature', 'iv', 'ciphertext']) altered.push({ [field]: corrupt(p[field]) })
  for (const field of ['binding', 'verification', 'kem']) altered.push({ sender: { ...p.sender, [field]: corrupt(p.sender[field]) } })
  for (const slot of ['sent', 'to']) for (const field of ['encapsulation', 'wrapped']) {
    altered.push({ [slot]: { ...p[slot], [field]: corrupt(p[slot][field]) } })
  }
  for (const patch of altered) await assert.rejects(b.read(a, JSON.stringify({ ...p, ...patch })))
  await assert.rejects(b.read(a, JSON.stringify({ iv: p.iv, ciphertext: p.ciphertext })))
  await assert.rejects(b.read(a, original.replace('"version":4', '"version":1,"version":4')))
  await assert.rejects(b.read(other, original))
  await assert.rejects(other.read(a, original))
  const legacy = { ...b.identity.privateKey }
  delete legacy.serotinePQ
  const ecOnly = await b.api.importKey(legacy, 'encryption', 'private')
  await assert.rejects(b.api.decryptFromPeer(original, ecOnly, a.address), /Missing post-quantum/)
  await assert.rejects(b.api.encryptForPeer('no fallback', ecOnly, a.address), /Missing post-quantum/)
  assert.equal(await b.read(a, original), 'sealed')
})

test('no key, substituted directory data, replay, retirement and competing enrollments fail closed', async t => {
  const h = network(t), a = await h.client(), b = await h.client()
  await assert.rejects(a.send(b, 'hold'), /no post-quantum keys/)
  await b.enroll()
  const published = h.requests.find(r => r.action === 'keys:publish' && r.data.address === b.address)
  assert.equal((await (await h.send(published)).json()).success, false)
  const different = { ...b.identity.privateKey, serotinePQ: b.api.newPrivateSeed() }
  const replacement = await b.api.importKey(different, 'encryption', 'private')
  await assert.rejects(b.api.enrollDevice(replacement), /already has different/)
  await assert.rejects(b.api.restoreIdentityBackup(JSON.stringify(different), ''), /different post-quantum/)
  assert.equal((await b.api.loadIdentity()).privateKey.serotinePQ, b.identity.privateKey.serotinePQ)
  assert.equal(await b.read(a, await a.send(b, 'after upgrade')), 'after upgrade')
  const c = await h.client(null, async (body, response) => {
    if (body.action !== 'keys:read') return response
    const result = await response.json()
    result.bundle.kem = corrupt(result.bundle.kem)
    return Response.json(result)
  })
  await assert.rejects(c.send(b, 'hold'), /could not be verified/)
  const { bundle } = await b.api.deviceFor(replacement)
  const fresh = await a.api.importKey(a.identity.privateKey, 'encryption', 'private')
  h.sqlite.prepare('UPDATE PeerEncryptionKey SET kem=?,verification=?,binding=? WHERE address=?')
    .run(bundle.kem, bundle.verification, bundle.binding, b.address)
  await assert.rejects(a.api.encryptForPeer('hold', fresh, b.address), /key changed/)
  const retire = { version: 2, action: 'identity:retire', data: {}, proof: await b.api.createRequestProof('identity:retire', {}, b.identity.privateKey, b.address) }
  assert.equal((await (await h.send(retire)).json()).success, true)
  await assert.rejects(a.api.encryptForPeer('hold', fresh, b.address), /retired/)
})

test('a pre-PQ address migrates in place, publishes, and a held send retries without reloading the sender', async t => {
  const h = network(t), a = await h.client()
  // The old release stored only this P-256 JWK and the raw address.
  const pair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
  const legacy = { version: 2, publicKey: Buffer.from(await crypto.subtle.exportKey('raw', pair.publicKey)).toString('hex'),
    privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey) }
  const message = 'Synthetic held message'
  const id = crypto.randomUUID()
  const submit = async () => {
    const encryptedData = await a.send({ address: legacy.publicKey }, message)
    const data = { id, recipientPubKey: legacy.publicKey, encryptedData }
    const proof = await a.api.createRequestProof('event:send', data, a.identity.privateKey, a.address)
    return (await h.send({ version: 2, action: 'event:send', data, proof })).json()
  }
  await assert.rejects(submit(), a.api.MissingPeerKeyError)
  assert.equal(h.requests.filter(r => r.action === 'event:send').length, 0)
  const b = await h.client(null, undefined, legacy)
  assert.equal(b.address, legacy.publicKey)
  assert.equal(b.identity.privateKey.d, legacy.privateKey.d)
  assert.equal(Buffer.from(b.identity.privateKey.serotinePQ, 'base64').length, 64)
  assert.deepEqual(await b.api.loadIdentity(), b.identity)
  await b.api.confirmDeviceEnrollment(b.key)
  assert.equal((await submit()).success, true)
  const submitted = h.requests.find(r => r.action === 'event:send').data
  assert.equal(submitted.id, id)
  assert.equal(JSON.parse(submitted.encryptedData).version, 4)
  assert.equal(await b.read(a, submitted.encryptedData), message)
  const reads = h.requests.filter(r => r.action === 'keys:read' && r.proof.publicKey === a.address && r.data.address === b.address)
  assert.equal(reads.length, 2, 'sender retries the authenticated missing-directory lookup')
  const backup = await b.api.exportIdentityBackup(b.identity, 'encrypted transfer password')
  const linked = await h.client(backup)
  await linked.api.confirmDeviceEnrollment(linked.key)
  assert.equal(linked.address, legacy.publicKey)
  assert.equal(await linked.read(a, submitted.encryptedData), message)
})

test('registration confirmation repeats the same binding with fresh proofs and fails closed on a missing or invalid readback', async t => {
  const h = network(t)
  let readback = 'valid'
  const b = await h.client(null, async (body, response) => {
    if (body.action === 'keys:read' && readback === 'missing') return Response.json({ success: true, bundle: null })
    if (body.action === 'keys:read' && readback === 'invalid') {
      const result = await response.json()
      result.bundle.kem = corrupt(result.bundle.kem)
      return Response.json(result)
    }
    return response
  })
  await b.enroll()
  const before = h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address)
  readback = 'missing'
  await assert.rejects(b.api.confirmDeviceEnrollment(b.key), /did not return your registered keys/)
  readback = 'invalid'
  await assert.rejects(b.api.confirmDeviceEnrollment(b.key), /do not match this device/)
  readback = 'valid'
  await b.api.confirmDeviceEnrollment(b.key)
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address), before)
  const writes = h.requests.filter(r => r.action === 'keys:publish')
  assert.equal(writes.length, 4)
  assert.equal(new Set(writes.map(r => r.proof.nonce)).size, 4)
  assert.ok(writes.every(r => r.data.kem === before.kem && r.data.verification === before.verification))
  const conflicting = await b.api.importKey({ ...b.identity.privateKey, serotinePQ: b.api.newPrivateSeed() }, 'encryption', 'private')
  await assert.rejects(b.api.confirmDeviceEnrollment(conflicting), /different post-quantum keys/)
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address), before)
  // Synthetic missing-directory fixture: a locally pinned binding must not
  // be replaced by an unrelated restored seed even when no relay row exists.
  h.sqlite.prepare('DELETE FROM PeerEncryptionKey WHERE address=?').run(b.address)
  await assert.rejects(b.api.confirmDeviceEnrollment(conflicting), /different post-quantum keys/)
  assert.equal(h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address), undefined)
  await b.api.confirmDeviceEnrollment(b.key)
  assert.deepEqual(h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address), before)
})

test('a running device detects a lost binding and repairs it once, with the original keys and fresh proofs', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const h = network(t), a = await h.client(), b = await h.client()
  await b.enroll()
  const row = () => h.sqlite.prepare('SELECT * FROM PeerEncryptionKey WHERE address=?').get(b.address)
  const original = row()
  const checks = () => h.requests.filter(r => r.action === 'keys:read' && r.proof.publicKey === b.address)
  const writes = () => h.requests.filter(r => r.action === 'keys:publish' && r.data.address === b.address)
  await b.enroll()
  assert.equal(checks().length, 0)
  t.mock.timers.tick(300_001); h.state.now = Date.now()
  await b.enroll()
  assert.equal(checks().length, 1)
  assert.equal(writes().length, 1, 'healthy binding was not republished')
  h.sqlite.prepare('DELETE FROM PeerEncryptionKey WHERE address=?').run(b.address)
  await assert.rejects(a.send(b, 'waiting'), a.api.MissingPeerKeyError)
  t.mock.timers.tick(300_001); h.state.now = Date.now()
  await Promise.all([b.enroll(), b.enroll(), b.enroll()])
  assert.equal(checks().length, 3, 'read missing row and verify the repair')
  assert.equal(writes().length, 2)
  assert.notEqual(writes()[0].proof.nonce, writes()[1].proof.nonce)
  assert.deepEqual(row(), original)
  assert.equal(await b.read(a, await a.send(b, 'after repair')), 'after repair')
  h.sqlite.prepare('UPDATE PeerEncryptionKey SET binding=? WHERE address=?').run(corrupt(original.binding), b.address)
  t.mock.timers.tick(300_001); h.state.now = Date.now()
  await assert.rejects(b.enroll(), /do not match this device/)
  assert.equal(writes().length, 2, 'a conflicting row is never repaired or overwritten')
})

test('legacy identity migration is atomic, remains stable across old restores and refuses damaged seeds', async t => {
  const h = network(t), a = await h.client()
  const legacy = structuredClone(a.identity)
  delete legacy.privateKey.serotinePQ
  const name = 'serotine_identity_v2', serialized = JSON.stringify(legacy)
  a.storage.set(name, serialized)
  const save = a.localStorage.setItem
  a.localStorage.setItem = () => { throw new Error('quota') }
  await assert.rejects(a.api.loadIdentity(), /could not be saved/)
  assert.equal(a.storage.get(name), serialized)
  a.localStorage.setItem = save
  const [first, second] = await Promise.all([a.api.loadIdentity(), a.api.loadIdentity()])
  assert.deepEqual(first, second)
  assert.equal(first.publicKey, a.address)
  assert.notEqual(first.privateKey.serotinePQ, a.identity.privateKey.serotinePQ)
  assert.equal(Buffer.from(first.privateKey.serotinePQ, 'base64').length, 64)
  assert.deepEqual(await a.api.restoreIdentityBackup(serialized, ''), first)
  await assert.rejects(a.api.restoreIdentityBackup(JSON.stringify({ ...first.privateKey, serotinePQ: 'invalid' }), ''))
  assert.deepEqual(await a.api.loadIdentity(), first)
  assert.equal(h.requests.length, 0)
})

test('relay reports a visible upgrade error on older sends to or from enrolled identities', async t => {
  const h = network(t), alice = await h.client(), bob = await h.client()
  await alice.enroll()
  const legacy = JSON.stringify({ ciphertext: 'A'.repeat(72), iv: 'B'.repeat(16) })
  const submit = async (sender, recipient, action, encryptedData) => {
    const data = { recipientPubKey: recipient.address, encryptedData }
    if (action !== 'signal:send') data.id = crypto.randomUUID()
    const proof = await sender.api.createRequestProof(action, data, sender.identity.privateKey, sender.address)
    return (await h.send({ version: 2, action, data, proof })).json()
  }
  for (const action of ['event:send', 'message:send', 'signal:send']) {
    for (const [sender, recipient] of [[alice, bob], [bob, alice]]) {
      const result = await submit(sender, recipient, action, legacy)
      assert.equal(result.success, false)
      assert.match(result.error, /requires post-quantum/)
    }
  }
  await bob.enroll()
  const packet = await alice.send(bob, 'current version')
  for (const action of ['event:send', 'message:send', 'signal:send']) {
    const result = await submit(alice, bob, action, packet)
    assert.equal(result.success, true, result.error)
  }
})

test('Cloudflare storage v2 keeps the original public binding across worker restarts and delivers hybrid ciphertext through R2', async t => {
  const h = await require('./support/d1-workload.cjs').harness(root, true)
  t.after(() => h.dispose())
  const alice = await h.identity(), bob = await h.identity()
  const encryptedData = await h.client.encryptForPeer('retained v4', alice.pair.privateKey, bob.publicKey)
  const sender = JSON.parse(encryptedData).sender
  const recipient = JSON.parse(await h.client.encryptForPeer('self', bob.pair.privateKey, bob.publicKey)).sender
  await h.request(alice, 'keys:publish', sender)
  await h.request(bob, 'keys:publish', recipient)
  const data = { id: crypto.randomUUID(), recipientPubKey: bob.publicKey, encryptedData }
  await h.request(alice, 'event:send', data)
  await h.restart()
  assert.deepEqual((await h.request(bob, 'keys:read', { address: alice.publicKey })).bundle, sender)
  assert.deepEqual((await h.request(alice, 'keys:read', { address: bob.publicKey })).bundle, recipient)
  const feed = await h.request(bob, 'event:sync')
  assert.equal(feed.messages.length, 1)
  assert.equal(feed.messages[0].encryptedData, encryptedData)
  assert.equal(await h.client.decryptFromPeer(feed.messages[0].encryptedData, bob.pair.privateKey, alice.publicKey, 'incoming'), 'retained v4')
})
