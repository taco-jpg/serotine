const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { SUBJECT, BODY, validAddress, validOrigin, codeMatches, mailText, dispatcher, bindingForPage } = require('../scripts/wake-bridge.cjs')

const generation = '00000000-0000-4000-8000-000000000001'
const second = '00000000-0000-4000-8000-000000000002'
const reg = () => ({ generation, origin: 'http://localhost:3000', address: 'synthetic@example.invalid', verifiedAt: 1, sent: [] })

test('destination and verification inputs reject injection, wrong codes and expiry', () => {
  assert.equal(validAddress(reg().address), true)
  for (const value of ['a@b.example\r\nBcc: c@d.example', 'a@b.example,c@d.example', 'a <b@c.example>', 'a..b@c.example']) assert.equal(validAddress(value), false)
  for (const value of ['http://example.com', 'https://user:password@example.com', 'https://example.com/chat', 'file:///tmp']) assert.equal(validOrigin(value), false)
  assert.equal(validOrigin('https://example.com'), true)
  assert.equal(codeMatches('01234567', '01234567', 100, 100), true)
  assert.equal(codeMatches('01234567', '01234567', 100, 101), false)
  assert.equal(codeMatches('01234567', '01234568', 100, 99), false)
  assert.throws(() => mailText('a@b.example\nBcc: c@d.example', SUBJECT, BODY))
})

test('only a fixed envelope and body, persistent rate limits, failed delivery consumes reservation', async () => {
  let now = 100_000, saved, delivered = []
  const transport = async (...args) => { delivered.push(args) }
  const send = dispatcher(reg(), value => { saved = structuredClone(value) }, transport, () => now)
  assert.equal(await send(second), false)
  assert.equal(await send(generation), true)
  assert.deepEqual(delivered, [[reg().address, SUBJECT, BODY]])
  assert.equal(await send(generation), false)
  const restarted = dispatcher(saved, value => { saved = structuredClone(value) }, transport, () => now)
  assert.equal(await restarted(generation), false)
  for (let i = 1; i < 10; i++) { now += 60_000; assert.equal(await restarted(generation), true) }
  now += 60_000
  assert.equal(await restarted(generation), false)
  now += 3_600_000
  const failure = dispatcher(saved, value => { saved = structuredClone(value) }, async () => { throw Error('uncertain') }, () => now)
  assert.equal(await failure(generation), false)
  assert.equal(await dispatcher(saved, () => {}, transport, () => now)(generation), false)
  assert.equal(await dispatcher(reg(), () => { throw Error('disk') }, transport, () => now)(generation), false)
  assert.equal(delivered.length, 10)
})

test('binding rejects other origins, frames, pages, setup, old generations and extra arguments', async () => {
  let active = false, calls = 0, url = 'http://localhost:3000/chat'
  const frame = { url: () => url }, page = { mainFrame: () => frame }
  const handle = bindingForPage(page, reg(), () => active, async () => { calls++; return true })
  const source = { page, frame }
  assert.deepEqual(await handle(source, 'status'), { generation, active: false })
  assert.equal(await handle(source, 'wake', generation), null)
  active = true
  assert.equal(await handle(source, 'wake', second), null)
  assert.equal(await handle(source, 'wake', generation, 'plaintext'), null)
  assert.equal(await handle({ page: {}, frame }, 'wake', generation), null)
  assert.equal(await handle({ page, frame: { url: () => url } }, 'wake', generation), null)
  url = 'https://example.com/chat'
  assert.equal(await handle(source, 'wake', generation), null)
  url = 'http://localhost:3000/login'
  assert.equal(await handle(source, 'wake', generation), null)
  url = 'http://localhost:3000/chat'
  assert.equal(await handle(source, 'wake', generation), true)
  assert.equal(calls, 1)
})

function client() {
  const data = new Map(), calls = []
  let status = { generation, active: true }
  const window = { serotineLocalWake: async (...args) => {
    if (args[0] === 'status') return status
    calls.push(args); return true
  } }
  const localStorage = { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value), removeItem: key => data.delete(key) }
  const navigator = { locks: { request: async (_key, callback) => callback() } }
  const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/wake-bridge.ts'), 'utf8'), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText
  const compiled = { exports: {} }
  new Function('module', 'exports', 'window', 'localStorage', 'navigator', source)(compiled, compiled.exports, window, localStorage, navigator)
  return { api: compiled.exports, data, calls, changeStatus: value => { status = value } }
}
test('device-local default off, explicit per-identity/per-peer consent, old event, dedup and revocation', async () => {
  const { api, calls, changeStatus } = client()
  const status = await api.wakeStatus(), before = Date.now() - 1000
  assert.equal(await api.emitWake(status, 'a', 'b', 'event1', Date.now()), false)
  await api.setWakeConsent('a', 'b', generation, true)
  const after = Date.now() + 1
  assert.equal(await api.emitWake(status, 'a', 'b', 'old', before), false)
  assert.equal(await api.emitWake(status, 'other', 'b', 'event1', after), false)
  assert.equal(await api.emitWake(status, 'a', 'other', 'event1', after), false)
  assert.equal(await api.emitWake(status, 'a', 'b', 'event1', after), true)
  assert.equal(await api.emitWake(status, 'a', 'b', 'event1', after), false)
  assert.equal(await api.emitWake({ ...status, active: false }, 'a', 'b', 'event2', after), false)
  changeStatus({ generation: second, active: true })
  assert.equal(await api.emitWake(await api.wakeStatus(), 'a', 'b', 'event2', after), false)
  await assert.rejects(api.setWakeConsent('a', 'b', generation, true))
  changeStatus(status)
  await api.setWakeConsent('a', 'b', generation, false)
  assert.equal(await api.emitWake(status, 'a', 'b', 'event2', after), false)
  await api.setWakeConsent('a', 'b', generation, true)
  await api.revokeWakeConsent('a')
  assert.equal(await api.emitWake(status, 'a', 'b', 'event3', Date.now()), false)
  assert.deepEqual(calls, [['wake', generation]])
})

test('only new ordinary authenticated direct message model rows are eligible; fresh local policy wins', () => {
  const { api } = client(), owner = 'a', peer = 'b'
  const prefs = { accepted: [peer], blocked: [], archived: [], notifications: {}, directOnly: [] }
  const conversation = { id: peer, kind: 'direct', blocked: false, request: false, archived: false, notificationMode: 'all' }
  const event = { id: 'msg', author: peer, kind: 'message', conversationId: owner, recipients: [owner], payload: { content: 'private test content' } }
  const record = { local: false, event }
  const message = { id: 'msg', conversationId: peer, senderPubKey: peer, delivery: 'received' }
  const eligible = (r = record, m = message, c = conversation, p = prefs) => api.eligibleIncomingWake(r, m, c, owner, p, [])
  assert.equal(eligible(), true)
  for (const p of [{ blocked: [peer] }, { archived: [peer] }, { accepted: [] }, { directOnly: [peer] }, { notifications: { [peer]: 'muted' } }, { notifications: { [peer]: 'mentions' } }]) assert.equal(eligible(record, message, conversation, { ...prefs, ...p }), false)
  for (const c of [{ request: true }, { blocked: true }, { archived: true }, { kind: 'group' }, { privateTtlSeconds: 300 }]) assert.equal(eligible(record, message, { ...conversation, ...c }), false)
  for (const e of [{ kind: 'private-message' }, { kind: 'receipt' }, { kind: 'attachment' }, { kind: 'poll' }, { route: 'direct-only' }, { group: {} }, { author: owner }, { payload: { shared: {} } }]) assert.equal(eligible({ ...record, event: { ...event, ...e } }), false)
  assert.equal(eligible(record, { ...message, senderPubKey: 'other' }), false)
  assert.equal(eligible(record, { ...message, private: true }), false)
  assert.equal(eligible({ ...record, event: { ...event, payload: { content: 'mention', mentions: [owner] } } }, message, conversation, { ...prefs, notifications: { [peer]: 'mentions' } }), true)
})
