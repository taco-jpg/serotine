const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const { startEndpoint } = require('./support/hosted-rust.cjs')
const compiled = { exports: {} }
new Function('module', 'exports', ts.transpileModule(fs.readFileSync(path.join(__dirname, '../hosted-bot/policy.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(compiled, compiled.exports)
const { eligibleText, conversationVersion, reserveRate } = compiled.exports

// Claim checks now run against Resource::authorize in the Rust crate.
test('native service refuses accidental provisioning or unconfigured startup', () => {
  const { spawnSync } = require('node:child_process')
  const target = process.env.HOSTED_TARGET || process.env.CARGO_TARGET_DIR || 'target'
  const build = spawnSync('cargo', ['build', '--locked', '--target-dir', target, '-p', 'serotine-hosted'])
  assert.equal(build.status, 0, build.stderr.toString())
  const executable = path.resolve(target, 'debug', 'serotine-hosted' + (process.platform === 'win32' ? '.exe' : ''))
  for (const args of [[], ['provision'], ['serve'], ['serve', 'extra']]) {
    const result = spawnSync(executable, args, { env: { PATH: process.env.PATH }, timeout: 5000 })
    assert.equal(result.status, 1)
    assert.equal(result.stdout.toString(), '')
    assert.match(result.stderr.toString(), /Review private service configuration/)
  }
})

test('MCP scope isolation, strict arguments, no unauthorized invocation, generic polling and redacted failure', async t => {
  const calls = []
  const controller = { call: async (name, args) => {
    calls.push([name, args])
    if (name === 'read') throw Error('SENSITIVE PRIVATE TEXT')
    return { pending: true }
  } }
  const server = await startEndpoint(controller, async token => ['agent', 'owner'].includes(token) ? token : null)
  t.after(server.close)
  const url = server.url + '/mcp'
  const call = async (token, method, params, extra = {}) => {
    const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...extra },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }) })
    return { status: r.status, body: await r.json() }
  }
  assert.equal((await call('', 'tools/list')).status, 401)
  assert.equal((await call('other', 'tools/list')).status, 401)
  assert.equal((await call('owner', 'tools/list', {}, { Origin: 'https://evil.example' })).status, 403)
  const meta = await fetch(server.url + '/.well-known/oauth-protected-resource/mcp')
  assert.equal(meta.headers.get('cache-control'), 'no-store')
  assert.deepEqual(await meta.json(), { resource: 'https://bot.example.invalid/mcp',
    authorization_servers: ['https://auth.example.invalid'], scopes_supported: ['serotine.agent', 'serotine.owner'],
    bearer_methods_supported: ['header'] })
  assert.equal((await call('agent', 'initialize', { protocolVersion: '2025-03-26' })).body.result.protocolVersion, '2025-03-26')
  assert.equal((await call('agent', 'initialize', { protocolVersion: 'unsupported' })).body.result.protocolVersion, '2025-11-25')
  assert.equal((await call('agent', 'unknown')).body.error.code, -32601)
  assert.equal((await call('agent', 'ping', {}, { 'Content-Type': 'text/plain' })).status, 415)
  assert.equal((await call('agent', 'ping', { large: 'x'.repeat(32768) })).status, 400)
  const notification = await fetch(url, { method: 'POST', headers: { Authorization: 'Bearer agent', 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
  assert.equal(notification.status, 202)
  assert.equal(await notification.text(), '')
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
