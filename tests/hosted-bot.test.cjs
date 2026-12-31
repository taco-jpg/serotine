const assert = require('node:assert/strict')
const { test } = require('node:test')
const { once } = require('node:events')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { makeServer, authorizeClaims } = require('../hosted-bot/connector.cjs')
const compiled = { exports: {} }
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '../hosted-bot/policy.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(compiled, compiled.exports)
const { eligibleText, conversationVersion, reserveRate } = compiled.exports

const config = { resource: 'https://bot.example.invalid/mcp', issuer: 'https://auth.example.invalid', ownerSubject: 'verified-owner' }
test('OAuth claim boundary rejects inactive, wrong owner, issuer, audience, expiry and combined role', () => {
  const claims = { active: true, sub: config.ownerSubject, iss: config.issuer, aud: config.resource, exp: 2000, scope: 'serotine.agent' }
  assert.equal(authorizeClaims(claims, config, 1000), 'agent')
  assert.equal(authorizeClaims({ ...claims, scope: 'serotine.owner' }, config, 1000), 'owner')
  for (const patch of [{ active: false }, { sub: 'other' }, { iss: 'other' }, { aud: 'other' }, { exp: 0 },
    { scope: 'serotine.agent serotine.owner' }, { scope: 'other' }, { nbf: 9000 }]) assert.equal(authorizeClaims({ ...claims, ...patch }, config, 1000), null)
})

test('MCP scope isolation, strict arguments, no unauthorized invocation, generic polling and redacted failure', async t => {
  const calls = []
  const controller = { call: async (name, args) => {
    calls.push([name, args])
    if (name === 'read') throw Error('SENSITIVE PRIVATE TEXT')
    return { pending: true }
  } }
  const server = makeServer(config, controller, async token => ['agent', 'owner'].includes(token) ? token : null)
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  const url = 'http://127.0.0.1:' + server.address().port + '/mcp'
  const call = async (token, method, params, extra = {}) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return { status: r.status, body: await r.json() }
  }
  assert.equal((await call('', 'tools/list')).status, 401)
  assert.equal((await call('other', 'tools/list')).status, 401)
  assert.equal((await call('owner', 'tools/list', {}, { Origin: 'https://evil.example' })).status, 403)
  const agent = (await call('agent', 'tools/list')).body.result.tools.map(t => t.name)
  const owner = await call('owner', 'tools/list')
  assert.deepEqual(agent, ['identity', 'pending', 'list', 'read', 'reply', 'dismiss'])
  assert.equal(owner.status, 403)
  assert.equal((await call('agent', 'tools/call', { name: 'owner_list_dms' })).body.error.code, -32602)
  assert.equal((await call('owner', 'tools/call', { name: 'reply', arguments: { ticket: 'a'.repeat(64), text: 'x' } })).status, 403)
  assert.equal((await call('agent', 'tools/call', { name: 'reply', arguments: { ticket: 'a'.repeat(64), text: 'x', recipient: 'evil' } })).body.error.code, -32602)
  const ownerURL = url.replace('/mcp', '/owner/api')
  const ownerCall = (token, name, origin = 'https://bot.example.invalid') => fetch(ownerURL, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token, Origin: origin }, body: JSON.stringify({ name, args: {} }) })
  assert.equal((await ownerCall('agent', 'owner_list_dms')).status, 403)
  assert.equal((await ownerCall('owner', 'owner_list_dms', 'https://evil.example')).status, 403)
  assert.equal((await ownerCall('owner', 'reply')).status, 400)
  assert.equal((await fetch(url.replace('/mcp', '/owner'), { headers: { Authorization: 'Bearer agent' } })).status, 403)
  assert.equal((await fetch(url.replace('/mcp', '/owner'), { headers: { Authorization: 'Bearer owner' } })).status, 200)
  assert.deepEqual(calls, [])
  const wake = await call('agent', 'tools/call', { name: 'pending' })
  assert.deepEqual(wake.body.result.structuredContent, { pending: true })
  const failure = await call('agent', 'tools/call', { name: 'read', arguments: { ticket: 'a'.repeat(64) } })
  assert.equal(failure.body.result.isError, true)
  assert.ok(!JSON.stringify(failure).includes('SENSITIVE PRIVATE TEXT'))
  assert.equal(calls.length, 2)
})

test('text eligibility is current, accepted, ordinary, post-notice and recipient bound', () => {
  const bot = 'bot', owner = 'owner', peer = 'peer', now = 1000
  const prefs = { accepted: [peer], blocked: [], archived: [], notifications: {} }
  const direct = { id: peer, kind: 'direct', members: [bot, peer], request: false, blocked: false, archived: false, notificationMode: 'all' }
  const grant = { since: 10, readyAt: 20, version: 'direct:0' }
  const event = { id: 'id', author: peer, conversationId: bot, recipients: [bot], kind: 'message', timestamp: 30, payload: { content: 'hello' } }
  const r = { event, sequence: 1, receivedAt: 30, local: false }
  const m = { id: 'id', senderPubKey: peer, conversationId: peer, content: 'hello', delivery: 'received' }
  const allowed = (record = r, message = m, c = direct, p = prefs, g = grant) => eligibleText(record, message, c, p, bot, owner, g, now)
  assert.equal(allowed(), true)
  for (const patch of [{ local: true }, { legacy: true }, { sequence: undefined }, { receivedAt: 20 }]) assert.equal(allowed({ ...r, ...patch }), false)
  for (const patch of [{ author: bot }, { recipients: ['other'] }, { kind: 'private-message' }, { kind: 'attachment' }, { route: 'direct-only' }, { payload: { content: 'hello', shared: {} } }]) assert.equal(allowed({ ...r, event: { ...event, ...patch } }), false)
  for (const patch of [{ accepted: [] }, { blocked: [peer] }, { archived: [peer] }, { directOnly: [peer] }, { relationshipBoundaries: { [peer]: 25 } }, { notifications: { [peer]: 'muted' } }, { notifications: { [peer]: 'mentions' } }]) assert.equal(allowed(r, m, direct, { ...prefs, ...patch }), false)
  assert.equal(allowed(r, m, { ...direct, request: true }), false)
  assert.equal(allowed(r, m, { ...direct, privateTtlSeconds: 300 }), false)
  assert.equal(allowed(r, m, direct, prefs, { ...grant, readyAt: undefined }), false)
  assert.equal(allowed(r, { ...m, senderPubKey: 'other' }), false)
  assert.equal(allowed({ ...r, event: { ...event, payload: { ...event.payload, mentions: [bot] } } }, m, direct, { ...prefs, notifications: { [peer]: 'mentions' } }), true)
})

test('group content requires both owner and bot in the same authenticated current epoch', () => {
  const bot = 'bot', owner = 'owner', peer = 'peer', cid = 'group:g'
  const prefs = { accepted: [], blocked: [], archived: [], notifications: {} }
  const group = { id: cid, protocol: 2, members: [bot, owner, peer], signature: 'current' }
  const c = { id: cid, kind: 'group', group, members: group.members, notificationMode: 'all' }
  const event = { id: 'x', group, author: peer, conversationId: cid, recipients: [bot, owner], kind: 'message', timestamp: 30, payload: { content: 'group' } }
  const r = { event, sequence: 1, receivedAt: 30, local: false }
  const m = { id: 'x', senderPubKey: peer, conversationId: cid, delivery: 'received', content: 'group' }
  const grant = { since: 10, readyAt: 20, version: 'group:current' }
  assert.equal(eligibleText(r, m, c, prefs, bot, owner, grant, 1000), true)
  // An acceptance preference cannot authorize a misclassified group shell.
  assert.equal(conversationVersion({ id: cid, kind: 'direct', members: [bot, cid], notificationMode: 'all' },
    { ...prefs, accepted: [cid] }, bot, owner), null)
  assert.equal(conversationVersion({ ...c, request: true, members: [] }, { ...prefs, accepted: [cid] }, bot, owner), null)
  assert.equal(conversationVersion({ ...c, members: [bot, peer] }, prefs, bot, owner), null)
  assert.equal(conversationVersion({ ...c, members: [owner, peer] }, prefs, bot, owner), null)
  assert.equal(conversationVersion(c, { ...prefs, blocked: [peer] }, bot, owner), null)
  assert.equal(eligibleText({ ...r, event: { ...event, group: { ...group, signature: 'old' } } }, m, c, prefs, bot, owner, grant, 1000), false)
  assert.equal(eligibleText(r, m, { ...c, group: { ...group, signature: 'new' } }, prefs, bot, owner, grant, 1000), false)
})
test('rate reservations enforce per-conversation, global, and rolling limits', () => {
  const state = { attempts: [] }, now = 100000
  for (let i = 0; i < 4; i++) assert.equal(reserveRate(state, 'a', now), true)
  assert.equal(reserveRate(state, 'a', now), false)
  for (let i = 0; i < 4; i++) assert.equal(reserveRate(state, 'b', now), true)
  for (let i = 0; i < 2; i++) assert.equal(reserveRate(state, 'c', now), true)
  assert.equal(reserveRate(state, 'd', now), false)
  assert.equal(reserveRate(state, 'd', now + 60_001), true)
  assert.equal(reserveRate(state, 'd', now - 1), false)
})
