#!/usr/bin/env node
/* eslint-disable no-console */
/** Run the compiled Rust Worker in real local workerd with an isolated D1,
 * SQLite Durable Objects, R2 and hibernating WebSockets. No remote deployment,
 * production identity, or connected account is used. Build the browser and
 * Worker first. Node 22+ and the repository's Wrangler dependency are required.
 */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { spawn, spawnSync } = require('node:child_process')
const { once } = require('node:events')
const { webcrypto, randomBytes, randomUUID } = require('node:crypto')
const { runRuntimeProbes, summary } = require('./rust-runtime-perf.cjs')
const { compareAssetRouting } = require('./rust-asset-routing.cjs')

const root = path.resolve(__dirname, '..')
const wranglerRoot = path.dirname(require.resolve('wrangler/package.json'))
const wrangler = path.join(wranglerRoot, 'bin/wrangler.js')
const WebSocket = require(require.resolve('ws', { paths: [wranglerRoot] }))
const artifacts = process.env.SEROTINE_RUST_WORKER_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-rust-worker-'))
fs.mkdirSync(artifacts, { recursive: true })
let persist = fs.mkdtempSync(path.join(artifacts, 'isolated-storage-'))
const stores = [persist]
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const digest = async bytes => Buffer.from(await webcrypto.subtle.digest('SHA-256', bytes)).toString('hex')
const stages = []
const sockets = new Set()
let processHandle, logHandle, origin, frameNumber = 0
const external = process.env.SEROTINE_RUST_WORKER_ORIGIN

function localOrigin(value) {
  const url = new URL(value)
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Worker integration requires an isolated loopback URL.')
  assert.equal(url.username + url.password + url.search + url.hash, '')
  assert.equal(url.pathname, '/')
  return url.origin
}
async function availablePort() {
  if (process.env.SEROTINE_RUST_WORKER_PORT) {
    const port = Number(process.env.SEROTINE_RUST_WORKER_PORT)
    assert.ok(Number.isInteger(port) && port > 0 && port < 65536)
    return port
  }
  const listener = net.createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  return port
}
async function start(summaryEnabled = false, configPath = 'wrangler.rust.toml') {
  if (summaryEnabled) {
    assert.ok(!external, 'Missing-binding test must use a self-started local Worker.')
    // Never exercise a real AI binding, even if a reviewer enabled one locally.
    const config = fs.readFileSync(path.join(root, 'wrangler.rust.toml'), 'utf8')
    assert.doesNotMatch(config, /^[ \t]*\[[^\r\n]*\bai\b[^\r\n]*\]/mi, 'Missing-binding test requires no active AI binding.')
  }
  if (external) origin = localOrigin(external)
  else {
    assert.ok(fs.existsSync(path.join(root, 'dist/worker/index.js')), 'Build the Rust Worker first: node scripts/build-worker.mjs')
    assert.ok(fs.existsSync(path.join(root, 'dist/client/index.html')), 'Build the browser first: node scripts/build-client.mjs')
    origin ||= `http://127.0.0.1:${await availablePort()}`
    logHandle ||= fs.openSync(path.join(artifacts, 'workerd.log'), 'a')
    processHandle = spawn(process.execPath, [wrangler, 'dev', '--config', configPath, '--local',
      '--ip', '127.0.0.1', '--port', new URL(origin).port, '--inspector-port', '0', '--persist-to', persist, '--test-scheduled',
      '--var', `SUMMARY_AI_ENABLED:${summaryEnabled}`, '--var', 'CALL_TURN_KEY_ID:', '--var', 'CALL_TURN_API_TOKEN:',
      '--var', 'SEROTINE_CALL_SOCKET_DIAGNOSTICS:true',
      ...(process.env.SEROTINE_TEST_CALLS === '1' ? ['--var', 'CALL_STUN_URLS:'] : []),
      ...(process.env.SEROTINE_V5_PREVIEW === '1' && process.env.SEROTINE_V5_MIGRATION !== '1'
        ? ['--var', 'SEROTINE_V5_PREVIEW:1', '--var',
          'SEROTINE_V5_WITNESS_KEYS:' + (process.env.SEROTINE_V5_WITNESS_KEYS || '')] : [])],
    { cwd: root, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false', WRANGLER_SEND_ERROR_REPORTS: 'false', CLOUDFLARE_CF_FETCH_ENABLED: 'false' }, stdio: ['ignore', logHandle, logHandle] })
    processHandle.on('error', error => console.error(`Local workerd launch: ${error.message}`))
  }
  for (const until = Date.now() + 45_000; Date.now() < until;) {
    if (processHandle?.exitCode !== null && processHandle?.exitCode !== undefined) throw new Error(`Local Wrangler exited ${processHandle.exitCode}; see ${path.join(artifacts, 'workerd.log')}`)
    try {
      const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(1500) })
      if (response.ok && (await response.json()).runtime === 'rust') return
    } catch { /* local startup */ }
    await pause(150)
  }
  throw new Error('The local Rust Worker did not become ready.')
}
async function stop() {
  for (const socket of sockets) socket.terminate()
  sockets.clear()
  if (!processHandle || processHandle.exitCode !== null) return
  const exited = once(processHandle, 'exit')
  processHandle.kill('SIGTERM')
  await Promise.race([exited, pause(5000)])
  if (processHandle.exitCode === null) { processHandle.kill('SIGKILL'); await exited }
  processHandle = undefined
}
function passed(stage) { stages.push(stage); console.log(`PASS ${stage}`) }
async function identity() {
  const pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return { pair, publicKey: Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('hex'), sessionId: randomUUID() }
}
async function envelope(person, action, data = {}) {
  const payload = /^(call|room):/.test(action) ? { sessionId: person.sessionId, ...data } : data
  const proof = { publicKey: person.publicKey, timestamp: Date.now(), nonce: randomUUID() }
  const text = JSON.stringify(['serotine:request:v2', action, proof.publicKey, proof.timestamp, proof.nonce, payload])
  proof.signature = Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, person.pair.privateKey, new TextEncoder().encode(text))).toString('hex')
  return { version: /^(call|room|file|retention|group|direct|plugin):/.test(action) ? 1 : 2, action, data: payload, proof }
}
function route(action) {
  if (action === 'plugin:summary') return 'plugins/summary'
  if (/^(call|room):/.test(action)) return 'calls'
  if (/^file:/.test(action)) return 'files'
  if (/^retention:/.test(action)) return 'retention'
  if (/^group:/.test(action)) return 'groups'
  if (/^direct:/.test(action)) return 'direct'
  return 'relay'
}
async function rawRequest(body, bytes) {
  const headers = { origin, 'content-type': bytes ? 'application/octet-stream' : 'application/json' }
  if (body.action.startsWith('event:')) headers['x-serotine-events'] = '1'
  if (bytes) headers['x-serotine-file-request'] = JSON.stringify(body)
  return fetch(`${origin}/api/${route(body.action)}`, {
    method: bytes ? 'PUT' : 'POST', headers, body: bytes || JSON.stringify(body), signal: AbortSignal.timeout(30_000),
  })
}
async function request(person, action, data = {}, options = {}) {
  const response = await rawRequest(options.envelope || await envelope(person, action, data), options.bytes)
  if (options.raw) return response
  const result = await response.json()
  assert.equal(response.status, 200, `${action}: HTTP ${response.status} ${JSON.stringify(result)}`)
  assert.equal(result.success, true, `${action}: ${JSON.stringify(result)}`)
  return result
}
const scope = (a, b) => { const [first, second] = [a.publicKey, b.publicKey].sort(); return { kind: 'direct', first, second, timestamp: Date.now() } }
async function socketClient(person, options = {}) {
  const socket = new WebSocket(`${origin.replace(/^http/, 'ws')}/api/calls/socket`, { origin: options.origin || origin, handshakeTimeout: 10_000 })
  sockets.add(socket)
  const pending = new Map(), frames = []
  socket.on('message', bytes => {
    const frame = JSON.parse(bytes.toString()); frames.push(frame)
    if (frame.type === 'response') {
      if (options.ack !== false) socket.send(JSON.stringify({ type: 'ack', id: frame.id }))
      const waiter = pending.get(frame.id)
      if (waiter) { pending.delete(frame.id); clearTimeout(waiter.timer); waiter.resolve(frame) }
    }
  })
  socket.on('close', () => {
    sockets.delete(socket)
    for (const waiter of pending.values()) { clearTimeout(waiter.timer); waiter.reject(new Error('Calling socket closed before replying.')) }
    pending.clear()
  })
  const raw = frame => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(frame.id); reject(new Error(`Calling response timed out: ${frame.body.action}`)) }, 20_000)
    pending.set(frame.id, { resolve, reject, timer }); socket.send(JSON.stringify(frame))
  })
  const send = async (action, data = {}, id = `frame-${frameNumber++}`) => raw({ type: action === 'call:socket' ? 'auth' : 'request', id, body: await envelope(person, action, data) })
  await once(socket, 'open')
  const client = { socket, frames, raw, send }
  if (options.auth !== false) {
    client.auth = { type: 'auth', id: `frame-${frameNumber++}`, body: await envelope(person, 'call:socket') }
    const result = await raw(client.auth)
    assert.equal(result.status, 200, JSON.stringify(result))
    assert.equal(result.body.publicKey, person.publicKey)
  }
  return client
}
async function until(predicate, message, timeout = 5000) {
  for (const end = Date.now() + timeout; Date.now() < end;) { if (predicate()) return; await pause(20) }
  throw new Error(message)
}
function localD1(sql, expectedFailure = false) {
  assert.ok(!external, 'Legacy schema fixtures require the harness-owned isolated store.')
  const result = spawnSync(process.execPath, [wrangler, 'd1', 'execute', 'serotine-db', '--config', 'wrangler.rust.toml',
    '--local', '--persist-to', persist, '--command', sql, '--json'],
  { cwd: root, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' }, encoding: 'utf8', timeout: 30_000, maxBuffer: 2 * 1024 * 1024 })
  const output = `${result.stdout || ''}\n${result.stderr || ''}`
  fs.appendFileSync(path.join(artifacts, 'd1.log'), output)
  if (expectedFailure) {
    assert.notEqual(result.status, 0, 'An old D1 writer bypassed the migration fence.')
    assert.match(output, /Realtime storage moved; retry on the current Worker/)
    return
  }
  assert.equal(result.status, 0, `Local D1 fixture failed: ${output}`)
  return JSON.parse(result.stdout)
}
const literal = value => `'${String(value).replaceAll("'", "''")}'`
async function seedLegacy(a, b) {
  const proof = await envelope(a, 'call:heartbeat', { peers: [b.publicKey], incomingPeers: [b.publicKey] })
  const now = Date.now(), callId = randomUUID(), signalId = randomUUID(), encryptedData = randomBytes(64).toString('hex')
  // These are the original regular messenger D1 columns, independently seeded
  // before any Rust schema initialization or Durable Object exists.
  localD1(`
CREATE TABLE RequestNonce(publicKey TEXT NOT NULL, nonce TEXT NOT NULL, action TEXT NOT NULL, expiresAt INTEGER NOT NULL, PRIMARY KEY(publicKey,nonce));
CREATE TABLE CallPresence(publicKey TEXT NOT NULL, sessionId TEXT NOT NULL, peers TEXT NOT NULL, incomingPeers TEXT NOT NULL, expiresAt INTEGER NOT NULL, PRIMARY KEY(publicKey,sessionId));
CREATE TABLE CallSession(callId TEXT PRIMARY KEY, caller TEXT NOT NULL, recipient TEXT NOT NULL, callerSession TEXT NOT NULL, recipientSession TEXT, status TEXT NOT NULL, createdAt INTEGER NOT NULL, inviteExpiresAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL, callerAliveUntil INTEGER NOT NULL, recipientAliveUntil INTEGER NOT NULL, reason TEXT, noHistory INTEGER NOT NULL DEFAULT 0);
CREATE TABLE CallSignal(sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, callId TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, senderSession TEXT NOT NULL, targetSession TEXT, expiresAt INTEGER NOT NULL, encryptedData TEXT NOT NULL);
CREATE TABLE CallRoomSignal(sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, roomId TEXT NOT NULL, sender TEXT NOT NULL, recipient TEXT NOT NULL, senderSession TEXT NOT NULL, targetSession TEXT NOT NULL, expiresAt INTEGER NOT NULL, encryptedData TEXT NOT NULL);
CREATE INDEX legacy_call_signal_recipient ON CallSignal(recipient,sequence);
INSERT INTO RequestNonce VALUES(${literal(a.publicKey)},${literal(proof.proof.nonce)},'call:heartbeat',${now + 60_000});
INSERT INTO CallPresence VALUES(${literal(a.publicKey)},${literal(a.sessionId)},${literal(JSON.stringify([b.publicKey]))},${literal(JSON.stringify([b.publicKey]))},${now + 120_000});
INSERT INTO CallPresence VALUES(${literal(b.publicKey)},${literal(b.sessionId)},${literal(JSON.stringify([a.publicKey]))},${literal(JSON.stringify([a.publicKey]))},${now + 120_000});
INSERT INTO CallSession VALUES(${literal(callId)},${literal(a.publicKey)},${literal(b.publicKey)},${literal(a.sessionId)},NULL,'ringing',${now},${now + 40_000},${now + 40_000},${now + 120_000},${now + 120_000},NULL,0);
INSERT INTO CallSignal VALUES(700,${literal(signalId)},${literal(callId)},${literal(a.publicKey)},${literal(b.publicKey)},${literal(a.sessionId)},NULL,${now + 40_000},${literal(encryptedData)});
INSERT INTO CallSignal VALUES(900,${literal(randomUUID())},${literal(callId)},${literal(a.publicKey)},${literal(b.publicKey)},${literal(a.sessionId)},NULL,${now + 40_000},${literal(encryptedData)});
DELETE FROM CallSignal WHERE sequence=900;
INSERT INTO CallRoomSignal VALUES(1100,${literal(randomUUID())},${literal(`group:${randomUUID()}:admin:${a.publicKey}`)},${literal(a.publicKey)},${literal(b.publicKey)},${literal(a.sessionId)},${literal(b.sessionId)},${now + 30_000},${literal(encryptedData)});
DELETE FROM CallRoomSignal;
`)
  return { proof, callId, signalId, encryptedData }
}
async function verifyLegacy(a, b, legacy) {
  assert.equal((await rawRequest(legacy.proof)).status, 409, 'An imported authentication nonce must remain consumed.')
  const capability = await request(a, 'call:capability', { peer: b.publicKey })
  assert.equal(capability.available, true, 'Original incoming peer presence must survive cutover.')
  assert.equal(capability.busy, true)
  const snapshot = await request(b, 'call:poll', { after: 699 })
  assert.equal(snapshot.signals[0].sequence, 700, 'Client cursors must retain original signal sequences.')
  assert.equal(snapshot.signals[0].id, legacy.signalId)
  assert.equal(snapshot.signals[0].encryptedData, legacy.encryptedData)
  assert.equal(snapshot.nextCursor, 700)
  await request(b, 'call:claim', { callId: legacy.callId, noHistory: false })
  const nextSignal = { id: randomUUID(), callId: legacy.callId, sender: a.publicKey, recipient: b.publicKey,
    senderSession: a.sessionId, targetSession: b.sessionId, expiresAt: Date.now() + 30_000, encryptedData: legacy.encryptedData }
  await request(a, 'call:send', { signal: nextSignal, noHistory: false })
  const highCursor = await request(b, 'call:poll', { after: 900 })
  assert.equal(highCursor.signals[0]?.id, nextSignal.id, 'Deleted source signal sequences must not be reused after migration.')
  assert.equal(highCursor.signals[0].sequence, 901)
  await request(a, 'call:finish', { callId: legacy.callId, reason: 'ended', noHistory: false })
  const group = { id: `group:${randomUUID()}`, name: 'Worker migration room', admin: a.publicKey,
    members: [a.publicKey, b.publicKey], epoch: 1, updatedAt: Date.now() }
  const groupText = JSON.stringify(['serotine:group:v3', group.id, group.name, group.admin, group.members, group.epoch, group.updatedAt])
  group.signature = Buffer.from(await webcrypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, a.pair.privateKey, new TextEncoder().encode(groupText))).toString('hex')
  const target = { kind: 'group', group }
  const joined = await request(a, 'room:join', { target, mode: 'voice', policy: 'all' })
  await request(b, 'room:join', { target, mode: 'voice', policy: 'all' })
  const roomId = joined.room.roomId
  const roomSignal = { id: randomUUID(), roomId, sender: a.publicKey, recipient: b.publicKey,
    senderSession: a.sessionId, targetSession: b.sessionId, expiresAt: Date.now() + 30_000, encryptedData: legacy.encryptedData }
  await request(a, 'room:send', { signal: roomSignal })
  const roomFeed = await request(b, 'room:poll', { target, after: 1100 })
  assert.equal(roomFeed.signals[0]?.id, roomSignal.id, 'An entirely deleted source room feed must retain its allocation counter.')
  assert.equal(roomFeed.signals[0].sequence, 1101)
  await request(a, 'room:leave', { roomId })
  await request(b, 'room:leave', { roomId })
  const fences = localD1("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='trigger' AND name LIKE 'serotine_v2_fence_%'")
  assert.equal(fences[0].results[0].n, 15)
  localD1('UPDATE CallPresence SET expiresAt=expiresAt+1', true)
  passed('Original D1 cutover preserves nonce replay, surviving/deleted signal cursors, presence, device claims and old-writer fences')
}
async function assertSummaryUnavailable(person) {
  const body = await envelope(person, 'plugin:summary', { messages: [{ speaker: 'Participant 1', text: 'Synthetic preview only.' }] })
  const response = await rawRequest(body)
  assert.equal(response.status, 503)
  assert.match(response.headers.get('cache-control'), /no-store/)
  const result = await response.json()
  assert.equal(result.success, false)
  assert.equal(result.code, 'summary-unavailable')
  assert.doesNotMatch(JSON.stringify(result), /Synthetic preview/)
}
async function verifyFresh() {
  await stop()
  persist = fs.mkdtempSync(path.join(artifacts, 'fresh-storage-'))
  stores.push(persist)
  await start(true)
  const [a, b] = await Promise.all([identity(), identity()])
  // No D1 fixture exists: bootstrap must tolerate absent source and target
  // sqlite_sequence tables before it creates its first signaling tables.
  assert.deepEqual((await request(a, 'event:sync')).messages, [])
  await assertSummaryUnavailable(a)
  passed('Enabled summary without an AI binding fails closed in local workerd')
  await request(a, 'call:heartbeat', { peers: [b.publicKey], incomingPeers: [b.publicKey] })
  await request(b, 'call:heartbeat', { peers: [a.publicKey], incomingPeers: [a.publicKey] })
  const callId = randomUUID()
  const invite = { id: randomUUID(), callId, sender: a.publicKey, recipient: b.publicKey,
    senderSession: a.sessionId, targetSession: null, expiresAt: Date.now() + 30_000, encryptedData: randomBytes(64).toString('hex') }
  await request(a, 'call:invite', { signal: invite, noHistory: false })
  await request(b, 'call:claim', { callId, noHistory: false })
  const signal = { ...invite, id: randomUUID(), targetSession: b.sessionId, expiresAt: Date.now() + 30_000 }
  await request(a, 'call:send', { signal, noHistory: false })
  const snapshot = await request(b, 'call:poll', { after: 0 })
  assert.equal(snapshot.signals[0].id, signal.id)
  assert.equal(snapshot.signals[0].sequence, 2)
  const packet = { id: randomUUID(), recipientPubKey: b.publicKey, encryptedData: randomBytes(128).toString('hex') }
  await request(a, 'event:send', packet)
  assert.equal((await request(b, 'event:sync')).messages[0].encryptedData, packet.encryptedData)
  await request(a, 'call:finish', { callId, reason: 'ended', noHistory: false })
  passed('Empty installation bootstraps absent sequence tables, new call cursors and R2 event hydration')
}

async function main() {
  if (process.env.SEROTINE_V5_PREVIEW === '1') {
    await start()
    const child = spawn(process.execPath, [path.join(root, 'scripts/rust-browser-smoke.cjs')], {
      cwd: root, stdio: 'inherit', env: { ...process.env, SEROTINE_TEST_URL: origin, SEROTINE_RUST_BROWSER_RUNTIME: 'worker' },
    })
    const [status] = await once(child, 'exit')
    assert.equal(status, 0, 'Worker v5 browser flow failed')
    return
  }
  if (!external) {
    const originalPersist = persist
    const synthetic = await identity()
    const comparisonStart = async (summaryEnabled, configPath) => {
      persist = fs.mkdtempSync(path.join(artifacts, 'routing-storage-'))
      stores.push(persist)
      await start(summaryEnabled, configPath)
    }
    const signedSync = async () => {
      const began = performance.now()
      const response = await rawRequest(await envelope(synthetic, 'event:sync'))
      const bytes = Buffer.from(await response.arrayBuffer())
      assert.equal(response.status, 200)
      assert.deepEqual(JSON.parse(bytes.toString('utf8')), { success: true, messages: [], nextCursor: 0, hasMore: false })
      return { status: response.status, headers: Object.fromEntries(response.headers), bytes: bytes.length,
        sha256: await digest(bytes), wallMs: performance.now() - began }
    }
    let routingReport
    try {
      routingReport = await compareAssetRouting({ root, artifacts, start: comparisonStart, stop, getOrigin: () => origin, signedSync })
    } finally { persist = originalPersist }
    if (routingReport.status === 'rejected') {
      passed('Original Worker-first routing assertions; asset-first experiment rejected, production unchanged')
    } else {
      passed('Local-only asset-first parity verified; production still Worker-first')
    }
  }
  // Legacy leases last only 30–40 seconds. Seed after the two comparisons, not before.
  const [a, b, outsider] = await Promise.all([identity(), identity(), identity()])
  const imported = external ? undefined : await seedLegacy(a, b)
  const started = performance.now()
  await start()
  const startupToHealthMs = performance.now() - started
  const runtimePerf = external ? null : await runRuntimeProbes({ origin, runtime: 'worker',
    assetRoot: path.join(root, 'dist/client'), workerWasm: path.join(root, 'dist/worker/serotine_worker_bg.wasm') })
  const savePerf = () => {
    if (runtimePerf) fs.writeFileSync(path.join(artifacts, 'runtime-perf.json'), JSON.stringify(runtimePerf, null, 2) + '\n')
  }
  if (runtimePerf) {
    runtimePerf.localStartupToHealthMs = startupToHealthMs
    savePerf()
    const idle = []
    for (let i = 0; i < 6; i++) {
      const begin = performance.now()
      assert.deepEqual((await request(outsider, 'event:sync')).messages, [])
      idle.push(performance.now() - begin)
    }
    runtimePerf.signedEmptySync = { firstMs: idle[0], warmWall: summary(idle.slice(1)) }
    savePerf()
    passed('Bounded static asset and signed idle-sync performance probes')
  }
  const home = await fetch(origin)
  assert.equal(home.status, 200)
  assert.match(await home.text(), /Serotine/)
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff')
  const wrongOrigin = await fetch(`${origin}/api/relay`, { method: 'POST', headers: { origin: 'https://invalid.example', 'content-type': 'application/json' }, body: '{}' })
  assert.equal(wrongOrigin.status, 403)
  passed('Rust Wasm entrypoint, static assets and same-origin HTTP policy')
  if (!external) {
    await assertSummaryUnavailable(a)
    passed('Default-off summary fails closed in local workerd')
  }

  if (imported) await verifyLegacy(a, b, imported)
  assert.deepEqual((await request(a, 'event:sync')).messages, [])
  const conversation = scope(a, b)
  const packet = { id: randomUUID(), recipientPubKey: b.publicKey, encryptedData: `opaque-worker-packet:${randomBytes(512).toString('hex')}`, retention: conversation }
  const sendEnvelope = await envelope(a, 'event:send', packet)
  await request(a, 'event:send', packet, { envelope: sendEnvelope })
  const duplicate = await (await rawRequest(sendEnvelope)).json()
  assert.equal(duplicate.success, false)
  assert.match(duplicate.error, /already used/)
  const feed = await request(b, 'event:sync')
  assert.equal(feed.messages.length, 1)
  assert.equal(feed.messages[0].encryptedData, packet.encryptedData)
  assert.equal(feed.messages[0].id, packet.id)
  assert.ok(feed.nextCursor > 0)
  assert.deepEqual((await request(b, 'event:sync', { after: feed.nextCursor })).messages, [])
  assert.deepEqual((await request(outsider, 'event:sync')).messages, [])
  assert.equal((await request(a, 'event:sync')).messages[0].id, packet.id)
  const legacy = { id: randomUUID(), recipientPubKey: b.publicKey, encryptedData: randomBytes(256).toString('hex') }
  await request(a, 'message:send', legacy)
  assert.equal((await request(b, 'message:inbox')).messages[0].encryptedData, legacy.encryptedData)
  await request(b, 'message:ack', { id: legacy.id, senderPubKey: a.publicKey })
  assert.deepEqual((await request(b, 'message:inbox')).messages, [])
  passed('Additive D1/DO schema, WebCrypto signatures, nonce replay, R2 event hydration and legacy inbox')

  const uploadId = randomUUID(), messageId = randomUUID(), capability = randomBytes(32).toString('hex')
  const size = external ? 32 * 1024 : 4 * 1024 * 1024
  const bytes = randomBytes(size + 16), chunkHash = await digest(bytes)
  await request(a, 'file:init', { uploadId, size, chunkCount: 1, accessHash: await digest(new TextEncoder().encode(capability)) })
  const chunk = { uploadId, index: 0, size: bytes.byteLength, digest: chunkHash }
  const firstUpload = performance.now()
  await request(a, 'file:chunk', chunk, { bytes })
  const retryUpload = performance.now()
  await request(a, 'file:chunk', chunk, { bytes })
  const uploadDone = performance.now()
  if (runtimePerf) {
    runtimePerf.chunk = { bytes: bytes.length, uploadWallMs: retryUpload - firstUpload, retryWallMs: uploadDone - retryUpload }
    savePerf()
  }
  await request(a, 'file:complete', { uploadId })
  await request(a, 'file:publish', { uploadId })
  const manifestHash = await digest(new TextEncoder().encode(JSON.stringify([chunkHash])))
  await request(a, 'file:delivery', { uploadId, messageId, manifestHash, recipients: [b.publicKey], scope: conversation })
  const denied = await request(b, 'file:read', { uploadId, index: 0, capability: '0'.repeat(64) }, { raw: true })
  assert.equal(denied.status, 404)
  const readStarted = performance.now()
  const download = await request(b, 'file:read', { uploadId, index: 0, capability }, { raw: true })
  assert.equal(download.status, 200)
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), bytes)
  if (runtimePerf) {
    runtimePerf.chunk.readWallMs = performance.now() - readStarted
    savePerf()
  }
  const received = { uploadId, messageId, manifestHash, capability }
  await request(b, 'file:received', received)
  await request(b, 'file:received', received)
  assert.equal((await request(b, 'file:read', { uploadId, index: 0, capability }, { raw: true })).status, 410)
  passed('Conditional R2 file chunks, byte-exact retrieval, capability checks and completion reclamation')

  await assert.rejects(socketClient(outsider, { origin: 'https://invalid.example' }), /403/)
  const caller = await socketClient(a), callee = await socketClient(b), unrelated = await socketClient(outsider)
  assert.equal((await caller.send('call:heartbeat', { peers: [b.publicKey], incomingPeers: [b.publicKey] })).status, 200)
  assert.equal((await callee.send('call:heartbeat', { peers: [a.publicKey], incomingPeers: [a.publicKey] })).status, 200)
  const callId = randomUUID()
  const signal = { id: randomUUID(), callId, sender: a.publicKey, recipient: b.publicKey, senderSession: a.sessionId,
    targetSession: null, expiresAt: Date.now() + 30_000, encryptedData: 'e'.repeat(64) }
  const invited = await request(a, 'call:invite', { signal, noHistory: false })
  assert.equal(invited._notify, undefined)
  await until(() => callee.frames.some(frame => frame.type === 'changed'), 'HTTP call mutation did not wake its recipient socket.')
  assert.equal(unrelated.frames.some(frame => frame.type === 'changed'), false)
  assert.equal((await callee.send('call:poll', { after: 0 })).body.signals[0].id, signal.id)
  const claim = await callee.send('call:claim', { callId, noHistory: false })
  assert.equal(claim.status, 200, JSON.stringify(claim))
  const activeSignal = { ...signal, id: randomUUID(), targetSession: b.sessionId, expiresAt: Date.now() + 30_000 }
  assert.equal((await caller.send('call:send', { signal: activeSignal, noHistory: false })).status, 200)
  assert.ok((await callee.send('call:poll', { after: 0 })).body.signals.some(value => value.id === activeSignal.id))
  // Reusing a response ID is valid only after its ACK cleared the bounded cache.
  assert.equal((await caller.send('call:poll', { after: 0 }, 'ack-reuse')).status, 200)
  await pause(40)
  assert.equal((await caller.send('call:poll', { after: 0 }, 'ack-reuse')).status, 200)
  const configuration = await caller.send('call:configuration', { policy: 'all' })
  assert.equal(configuration.status, 200)
  assert.equal(configuration.body.relayAvailable, false)
  const finished = await request(a, 'call:finish', { callId, reason: 'ended', noHistory: false })
  assert.equal(finished.session.status, 'ended')
  assert.equal(finished._notify, undefined)
  const replay = await socketClient(a, { auth: false })
  assert.equal((await replay.raw(caller.auth)).status, 409)
  const binaryClosed = once(unrelated.socket, 'close')
  unrelated.socket.send(Buffer.from([1, 2, 3]))
  assert.equal((await binaryClosed)[0], 1003)
  const unauthenticated = await socketClient(outsider, { auth: false })
  // Locked Miniflare can retain TCP after a WebSocket close handshake (also
  // reproduced with a minimal JavaScript Durable Object). Observe the protocol
  // close frame so this deadline measures server authentication enforcement.
  const deadline = Promise.race([once(unauthenticated.socket._receiver, 'conclude'), pause(14_000).then(() => { throw new Error('Durable Object authentication alarm did not close the socket.') })])
  assert.equal((await deadline)[0], 4001)
  passed('Hibernating WebSocket auth, HTTP peer wakeups, device claims, ACKs, replay, binary denial and alarm deadline')

  assert.equal((await request(outsider, 'retention:close', { scope: conversation }, { raw: true })).status, 403)
  const closeEnvelope = await envelope(b, 'retention:close', { scope: conversation })
  const closed = await request(b, 'retention:close', { scope: conversation }, { envelope: closeEnvelope })
  assert.equal(closed.removed, 1)
  assert.deepEqual((await request(b, 'event:sync')).messages, [])
  const stale = await (await request(a, 'event:send', { ...packet, id: randomUUID() }, { raw: true })).json()
  assert.equal(stale.success, false)
  await request(outsider, 'identity:retire')
  const retired = await (await request(outsider, 'event:sync', {}, { raw: true })).json()
  assert.equal(retired.success, false)
  assert.match(retired.error, /retired/)
  assert.equal((await request(outsider, 'call:heartbeat', { peers: [], incomingPeers: [] }, { raw: true })).status, 403)
  passed('Permanent retention closure and retired identity denial across D1 and realtime DO')

  if (!external) {
    const scheduled = await fetch(`${origin}/__scheduled?cron=${encodeURIComponent('*/5 * * * *')}`, { signal: AbortSignal.timeout(30_000) })
    assert.equal(scheduled.status, 200, await scheduled.text())
    await until(() => fs.readFileSync(path.join(artifacts, 'workerd.log'), 'utf8').includes('serotine.payload_migration'), 'Scheduled Rust maintenance did not complete.', 15_000)
    passed('Rust scheduled handler runs bounded storage maintenance')
    await stop()
    await start()
    assert.equal((await rawRequest(closeEnvelope)).status, 409)
    assert.deepEqual((await request(b, 'event:sync')).messages, [])
    assert.equal((await request(outsider, 'call:heartbeat', { peers: [], incomingPeers: [] }, { raw: true })).status, 403)
    if (imported) {
      const restored = await request(b, 'call:poll', { after: 0 })
      assert.equal(restored.sessions.find(session => session.callId === imported.callId)?.status, 'ended', 'An imported source snapshot must not overwrite subsequent live DO state on restart.')
      assert.equal(restored.signals.some(signal => signal.id === imported.signalId), false)
    }
    passed('Worker restart preserves nonce replay, conversation tombstones and retirement mirrors')
    await verifyFresh()
  }
  fs.writeFileSync(path.join(artifacts, 'result.json'), JSON.stringify({ success: true, runtime: 'real local workerd', stages, origin, persist, stores }, null, 2) + '\n')
  console.log(`Worker integration artifacts: ${artifacts}`)
}
// A migration rehearsal must switch both compiled bundles on the same local
// origin and keep the original D1, R2 and Durable Object storage across restarts.
module.exports = {
  async startLocal(config) {
    assert.ok(!external, 'A migration rehearsal requires a disposable local Worker.')
    await start(false, config)
    return origin
  },
  stop,
  async close() {
    await stop()
    if (logHandle !== undefined) fs.closeSync(logHandle)
  },
}
if (require.main === module) main().catch(error => {
  fs.writeFileSync(path.join(artifacts, 'result.json'), JSON.stringify({ success: false, stages, error: error.stack, origin, persist, stores }, null, 2) + '\n')
  console.error(error.stack)
  const runtimeLog = path.join(artifacts, 'workerd.log')
  if (fs.existsSync(runtimeLog)) {
    console.error('Local workerd diagnostics (bounded tail):')
    console.error(fs.readFileSync(runtimeLog, 'utf8').slice(-16_000))
  }
  console.error(`Worker integration artifacts: ${artifacts}`)
  process.exitCode = 1
}).finally(module.exports.close)
