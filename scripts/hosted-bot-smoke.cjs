#!/usr/bin/env node
/* eslint-disable no-console */
/** Real Rust relay, actual human-facing React UI, pinned managed client and
 * local HTTP connector. Synthetic identities and mock OAuth only. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const net = require('node:net')
const { once } = require('node:events')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright')
const { bundle, isolatedPage, pageController } = require('../hosted-bot/runtime.cjs')
const { makeServer } = require('../hosted-bot/connector.cjs')
const root = path.resolve(__dirname, '..')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const notice = 'Moshenic is Bowen’s managed assistant; messages are end-to-end encrypted and the owner may review DMs.'
const marker = 'SYNTHETIC-MANAGED-BOT-TEXT-' + Date.now()
const resources = { resource: 'https://bot.example.invalid/mcp', issuer: 'https://auth.example.invalid', ownerSubject: 'synthetic-owner' }

async function until(fn, label, timeout = 60_000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    const value = await fn()
    if (value) return value
    await pause(350)
  }
  throw Error(label)
}
async function port() {
  const server = net.createServer()
  server.listen(0, '127.0.0.1'); await once(server, 'listening')
  const p = server.address().port
  await new Promise(resolve => server.close(resolve)); return p
}
async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-hosted-bot-'))
  const p = await port(), origin = 'http://127.0.0.1:' + p
  const executable = path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug', process.platform === 'win32' ? 'serotine-server.exe' : 'serotine-server')
  assert.ok(fs.existsSync(executable), 'Build the native Rust server first.')
  assert.ok(fs.existsSync(path.join(root, 'dist/client/index.html')), 'Build the static React client first.')
  const log = fs.openSync(path.join(temp, 'relay.log'), 'w', 0o600)
  const server = spawn(executable, ['--listen', '127.0.0.1:' + p, '--public-origin', origin,
    '--database', path.join(temp, 'relay.sqlite3'), '--objects', path.join(temp, 'objects'), '--assets', path.join(root, 'dist/client')],
  { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: 'false' }, stdio: ['ignore', log, log] })
  let browser, connector, controller, timer
  const errors = [], packets = []
  try {
    await until(async () => {
      if (server.exitCode !== null) throw Error('Synthetic Rust relay stopped.')
      try { return (await fetch(origin + '/healthz', { signal: AbortSignal.timeout(2000) })).ok } catch { return false }
    }, 'Synthetic relay did not start.', 30_000)
    browser = await chromium.launch({ executablePath: process.env.SEROTINE_CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
    function observe(page) {
      page.on('pageerror', error => errors.push(error.message))
      page.on('request', request => {
        if (request.url() !== origin + '/api/relay' || request.method() !== 'POST') return
        try {
          const data = request.postDataJSON()
          if (data.action !== 'event:send') return
          const wire = JSON.stringify(data)
          assert.ok(!wire.includes(marker) && !wire.includes(notice), 'Plaintext crossed relay boundary.')
          assert.equal(JSON.parse(data.data.encryptedData).version, 4)
          packets.push(data.data.recipientPubKey)
        } catch (e) { errors.push(e.message) }
      })
    }
    async function human() {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'block' })
      context.setDefaultTimeout(60_000)
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      const page = await context.newPage()
      observe(page)
      await page.goto(origin + '/login')
      await page.getByRole('button', { name: 'Create my identity', exact: true }).click()
      await page.waitForURL(origin + '/chat')
      await page.locator('[title="Inbox connected"]').waitFor()
      await page.getByRole('button', { name: 'Share my QR code', exact: true }).click()
      const invite = await page.getByLabel('Your invite link', { exact: true }).inputValue()
      const address = new URLSearchParams(new URL(invite).hash.slice(1)).get('invite')
      assert.match(address, /^04[0-9a-f]{128}$/)
      await page.keyboard.press('Escape')
      await page.getByRole('dialog').waitFor({ state: 'hidden' })
      return { page, address }
    }
    async function add(page, address, label) {
      await page.locator('#serotine-sidebar').getByRole('button', { name: 'Add contact', exact: true }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByLabel('Address or invite link', { exact: true }).fill(address)
      await dialog.locator('#contact-name').fill(label)
      await dialog.getByRole('button', { name: 'Add contact', exact: true }).click()
      await page.waitForURL(origin + '/chat/' + address)
      await page.getByRole('heading', { name: label, exact: true }).waitFor()
    }
    async function send(page, text) {
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
      await page.getByRole('button', { name: 'Send message', exact: true }).click()
      await page.locator('[id^="message-"]').filter({ hasText: text }).first().waitFor()
    }
    async function see(page, text) {
      await page.locator('[id^="message-"]').filter({ hasText: text }).first().waitFor()
    }
    const owner = await human(), friend = await human()
    const botContext = await browser.newContext({ serviceWorkers: 'block' })
    const botPage = await isolatedPage(botContext, origin, await bundle())
    observe(botPage)
    const { address: bot } = await botPage.evaluate(owner => window.SerotineManaged.provision(owner), owner.address)
    assert.notEqual(bot, owner.address); assert.notEqual(bot, friend.address)
    await botPage.evaluate(async ({ bot, owner }) => { window.managedBot = await window.SerotineManaged.open(bot, owner) }, { bot, owner: owner.address })
    controller = pageController(botPage)
    // Keep the connector's production errors redacted. Only this isolated,
    // synthetic test records underlying operation errors for positive assertions.
    let lastControllerFailure = ''
    const execute = controller.call
    controller.call = async (...args) => {
      lastControllerFailure = ''
      try { return await execute(...args) }
      catch (error) { lastControllerFailure = error.message; throw error }
    }
    const activeTokens = new Set(['agent', 'owner'])
    connector = makeServer(resources, controller, async token => activeTokens.has(token) ? token : null)
    connector.listen(0, '127.0.0.1'); await once(connector, 'listening')
    const url = 'http://127.0.0.1:' + connector.address().port
    let id = 0
    async function agent(name, args = {}, token = 'agent', failure = false) {
      const response = await fetch(url + '/mcp', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }) })
      const body = await response.json()
      if (failure) { assert.ok(!response.ok || body.error || body.result?.isError); return body }
      assert.ok(response.ok && !body.error && !body.result?.isError, 'Agent operation failed: ' + name)
      return body.result.structuredContent
    }
    async function review(name, args = {}, token = 'owner', failure = false) {
      const response = await fetch(url + '/owner/api', { method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Origin: 'https://bot.example.invalid' },
        body: JSON.stringify({ name, args }) })
      if (failure) { assert.ok(!response.ok); return response.json() }
      assert.equal(response.status, 200, 'Owner operation failed: ' + name + (args.action ? '/' + args.action : '') + (lastControllerFailure ? ': ' + lastControllerFailure : ''))
      return response.json()
    }
    let ticking = false
    timer = setInterval(async () => { if (ticking) return; ticking = true; try { await controller.tick() } catch { /* next poll */ } finally { ticking = false } }, 5000)
    assert.equal((await agent('identity')).address, bot)
    await add(friend.page, bot, 'Moshenic')
    await send(friend.page, marker + ' unaccepted')
    await until(async () => (await review('owner_conversations')).items.some(c => c.conversation === friend.address && c.request), 'No DM request reached the independent endpoint.')
    assert.deepEqual(await agent('pending'), { pending: false })
    assert.deepEqual((await review('owner_list_dms')).items, [])
    await review('owner_list_dms', {}, 'agent', true)
    await agent('owner_control', { conversation: friend.address, action: 'approve' }, 'agent', true)
    await review('owner_control', { conversation: friend.address, action: 'approve' })
    await see(friend.page, notice)
    await until(async () => (await review('owner_conversations')).items.some(c => c.conversation === friend.address && c.ready), 'DM disclosure not confirmed.')
    await pause(100)
    assert.deepEqual(await agent('pending'), { pending: false }, 'Pre-disclosure message must stay out of AI work.')
    await send(friend.page, marker + ' direct question')
    const dm = await until(async () => (await agent('list')).items.find(c => c.kind === 'direct'), 'No authorized direct message.')
    assert.deepEqual(await agent('pending'), { pending: true })
    assert.equal((await agent('read', { ticket: dm.ticket })).text, marker + ' direct question')
    assert.equal((await agent('read', { ticket: dm.ticket })).senderIsOwner, false)
    await agent('reply', { ticket: dm.ticket, text: marker + ' direct answer', recipient: owner.address }, 'agent', true)
    assert.equal((await agent('reply', { ticket: dm.ticket, text: marker + ' direct answer' })).queued, true)
    await see(friend.page, marker + ' direct answer')
    await agent('reply', { ticket: dm.ticket, text: 'duplicate' }, 'agent', true)
    assert.equal(await friend.page.locator('[id^="message-"]').filter({ hasText: marker + ' direct answer' }).count(), 1)
    assert.equal((await review('owner_read_dm', { ticket: dm.ticket })).text, marker + ' direct question')
    assert.deepEqual(await agent('pending'), { pending: false })
    console.log('PASS independent address, unaccepted DM, disclosure, authorized read, same-thread answer, dedup, owner-only review')

    await add(owner.page, friend.address, 'Synthetic friend')
    await send(owner.page, marker + ' unrelated human private')
    assert.deepEqual(await agent('pending'), { pending: false })
    await add(owner.page, bot, 'Moshenic')
    await owner.page.getByRole('button', { name: 'Create group chat', exact: true }).click()
    const groupDialog = owner.page.getByRole('dialog', { name: 'Create a group chat', exact: true })
    await groupDialog.getByLabel('Group name', { exact: true }).fill('Synthetic managed group')
    await groupDialog.getByRole('checkbox', { name: /Moshenic/ }).check()
    await groupDialog.getByRole('checkbox', { name: /Synthetic friend/ }).check()
    await groupDialog.getByRole('button', { name: 'Create group', exact: true }).click()
    await owner.page.waitForURL(u => decodeURIComponent(u.pathname).startsWith('/chat/group:'))
    const groupURL = owner.page.url(), group = decodeURIComponent(new URL(groupURL).pathname.slice('/chat/'.length))
    await friend.page.goto(groupURL)
    await friend.page.getByRole('button', { name: 'Accept', exact: true }).click()
    await until(async () => (await review('owner_conversations')).items.some(c => c.conversation === group && c.kind === 'group' && c.request && !c.ready), 'No signed group invitation.')
    await review('owner_control', { conversation: group, action: 'approve' }, 'agent', true)
    assert.equal((await review('owner_control', { conversation: group, action: 'approve' })).approved, true)
    await until(async () => (await review('owner_conversations')).items.some(c => c.conversation === group && c.memberCount === 3 && c.ready), 'Group membership/disclosure not confirmed.', 90_000)
    await see(owner.page, notice)
    await see(friend.page, notice)
    await pause(100)
    await send(friend.page, marker + ' group question')
    const work = await until(async () => (await agent('list')).items.find(c => c.kind === 'group'), 'No authorized group text.')
    assert.equal((await agent('read', { ticket: work.ticket })).text, marker + ' group question')
    await review('owner_read_dm', { ticket: work.ticket }, 'owner', true)
    assert.ok((await review('owner_list_dms')).items.every(c => c.kind === 'direct'))
    await agent('reply', { ticket: work.ticket, text: marker + ' group answer' })
    await see(owner.page, marker + ' group answer')
    await see(friend.page, marker + ' group answer')
    await agent('reply', { ticket: work.ticket, text: 'duplicate group' }, 'agent', true)
    const links = await botPage.evaluate(marker => {
      const engine = window.managedBot.engine
      return engine.records.filter(r => r.local && r.event.kind === 'message' && r.event.payload.content?.includes(marker + ' group answer'))
        .map(r => ({ conversation: r.event.conversationId, target: r.event.payload.replyTo, original: engine.records.find(x => x.event.id === r.event.payload.replyTo)?.event.payload.content }))
    }, marker)
    assert.equal(links.length, 1)
    assert.equal(links[0].conversation, group)
    assert.equal(links[0].original, marker + ' group question')
    console.log('PASS real signed group admission, current membership, group disclosure, same-thread reply to both members, no group review through DM inbox')

    await send(friend.page, marker + ' pending group message')
    const stale = await until(async () => (await agent('list')).items.find(c => c.kind === 'group'), 'No pending group message.')
    await owner.page.getByRole('button', { name: 'Conversation details, files and settings', exact: true }).click()
    await owner.page.getByRole('button', { name: 'Remove Moshenic from group', exact: true }).click()
    await owner.page.getByRole('dialog', { name: 'Remove group member?', exact: true }).getByRole('button', { name: 'Remove member', exact: true }).click()
    await until(async () => !(await review('owner_conversations')).items.some(c => c.conversation === group && c.ready), 'Revoked group membership still exposed.')
    await agent('read', { ticket: stale.ticket }, 'agent', true)
    await agent('reply', { ticket: stale.ticket, text: 'forbidden' }, 'agent', true)
    await owner.page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await send(owner.page, marker + ' after removal')
    assert.deepEqual(await agent('pending'), { pending: false })
    await friend.page.goto(origin + '/chat/' + bot)
    await send(friend.page, marker + ' direct revoke')
    const pending = await until(async () => (await agent('list')).items.find(c => c.kind === 'direct'), 'No pending DM.')
    await review('owner_control', { conversation: friend.address, action: 'revoke' })
    await agent('read', { ticket: pending.ticket }, 'agent', true)
    await agent('reply', { ticket: pending.ticket, text: 'forbidden' }, 'agent', true)
    await review('owner_read_dm', { ticket: pending.ticket }, 'owner', true)
    activeTokens.delete('agent')
    await agent('pending', {}, 'agent', true)
    assert.ok(packets.length > 0)
    assert.deepEqual(errors, [], 'No unexpected browser errors or plaintext relay packets.')
    console.log('PASS group removal, direct revocation, OAuth revocation, unrelated DM isolation and ciphertext-only relay')
  } finally {
    clearInterval(timer)
    if (connector) { connector.closeAllConnections(); connector.close() }
    await controller?.close()
    await browser?.close()
    if (server.exitCode === null) { server.kill('SIGINT'); await Promise.race([once(server, 'exit'), pause(5000)]); if (server.exitCode === null) server.kill('SIGKILL') }
    fs.closeSync(log)
    fs.rmSync(temp, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
