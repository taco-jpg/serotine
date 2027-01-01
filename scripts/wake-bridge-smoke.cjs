/* eslint-disable no-console */
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const assert = require('node:assert/strict')
const { spawn } = require('node:child_process')
const { chromium } = require('playwright')
const { localBrowserEnvironment } = require('./local-browser-support.cjs')
const { chooseFromAccount } = require('./inbox-smoke-support.cjs')
const { SUBJECT, BODY, dispatcher, bindingForPage } = require('./wake-bridge.cjs')
const root = path.resolve(__dirname, '..')
const port = process.env.SEROTINE_BROWSER_PORT || '3143'
assert.match(port, /^\d+$/)
const origin = 'http://localhost:' + port
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function identity() {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits', 'deriveKey'])
  return { version: 2, publicKey: Buffer.from(await crypto.subtle.exportKey('raw', keys.publicKey)).toString('hex'), privateKey: await crypto.subtle.exportKey('jwk', keys.privateKey) }
}
async function until(predicate, label, timeout = 35000) {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if (await predicate()) return
    await pause(250)
  }
  throw Error(label)
}
async function main() {
  const artifacts = fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-wake-test-'))
  const logPath = path.join(artifacts, 'server.log'), log = fs.openSync(logPath, 'w', 0o600)
  const env = await localBrowserEnvironment(root, artifacts)
  const server = spawn(process.execPath, [path.join(root, 'node_modules/next/dist/bin/next'), 'dev', '--webpack', '--port', port, '--hostname', '127.0.0.1'], { cwd: root, env, stdio: ['ignore', log, log] })
  let browser
  try {
    await until(async () => {
      if (server.exitCode !== null) throw Error('Local server exited; see ' + logPath)
      try { return (await fetch(origin, { signal: AbortSignal.timeout(3000) })).ok } catch { return false }
    }, 'Local server did not start', 120000)
    // Synthetic local test only. The actual companion CLI uses the Chromium sandbox.
    browser = await chromium.launch({ executablePath: process.env.SEROTINE_CHROMIUM_PATH, headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] })
    const errors = [], [alice, bob] = await Promise.all([identity(), identity()])
    const registration = { generation: crypto.randomUUID(), origin, address: 'synthetic@example.invalid', verifiedAt: 1, sent: [] }
    let clock = Date.now(), active = true
    const deliveries = []
    const dispatch = dispatcher(registration, () => {}, async (...args) => { deliveries.push(args) }, () => clock)

    async function client(who, peer, alias, companion = false) {
      const context = await browser.newContext({ viewport: { width: 1280, height: 900 } })
      context.setDefaultTimeout(35000)
      // No third-party requests, no production relay, no real email provider.
      await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      if (companion) await context.exposeBinding('serotineLocalWake', bindingForPage(page, registration, () => active, dispatch))
      await page.route(origin + '/__wake-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Isolated wake fixture</title>' }))
      await page.goto(origin + '/__wake-fixture')
      await page.evaluate(({ who, peer, alias }) => {
        localStorage.setItem('serotine_identity_v2', JSON.stringify(who))
        localStorage.setItem('serotine_contacts:' + who.publicKey, JSON.stringify([{ pub: peer.publicKey, alias }]))
      }, { who, peer, alias })
      await page.goto(origin + '/chat/' + peer.publicKey)
      await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
      return { context, page }
    }
    const sender = await client(bob, alice, 'Synthetic Alice')
    const recipient = await client(alice, bob, 'Synthetic Bob', true)
    const ui = recipient.page
    const settings = () => ui.getByRole('dialog', { name: 'Notifications and privacy', exact: true })
    async function openSettings() {
      await chooseFromAccount(ui, 'Notifications and privacy')
      await settings().getByRole('checkbox', { name: 'Wake for Synthetic Bob', exact: true }).waitFor()
    }
    async function closeSettings() { await settings().getByRole('button', { name: 'Close', exact: true }).click() }
    async function send(text) {
      await sender.page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
      await sender.page.getByRole('button', { name: 'Send message', exact: true }).click()
      await ui.locator('[id^="message-"]').filter({ hasText: text }).first().waitFor({ timeout: 60000 })
    }
    async function quiet(count) {
      // The recipient has rendered the authenticated event. Allow its asynchronous
      // local preference lock and binding to complete before a negative assertion.
      await pause(1500)
      assert.equal(deliveries.length, count)
    }
    await openSettings()
    assert.equal(await settings().getByRole('checkbox', { name: 'Wake for Synthetic Bob', exact: true }).isChecked(), false)
    await closeSettings()
    await send('Synthetic default off text')
    await quiet(0)
    // Configure through the actual human-facing notification settings, without
    // an external delivery during setup; then enable the fake local sink.
    active = false
    await openSettings()
    await settings().getByRole('checkbox', { name: 'Wake for Synthetic Bob', exact: true }).check()
    await closeSettings()
    await send('Synthetic setup only text')
    await quiet(0)
    active = true
    await send('Synthetic private payload must not reach the sink')
    await until(() => deliveries.length === 1, 'No generic wake from accepted direct message')
    assert.deepEqual(deliveries, [[registration.address, SUBJECT, BODY]])
    clock += 61_000
    await ui.reload()
    await ui.locator('[id^="message-"]').filter({ hasText: 'Synthetic private payload must not reach the sink' }).first().waitFor()
    await quiet(1)
    await ui.getByRole('button', { name: 'Conversation details, files and settings', exact: true }).click()
    const notification = ui.locator('#conversation-notifications')
    await notification.selectOption('muted')
    await until(() => notification.isEnabled(), 'Mute change did not finish')
    await ui.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await send('Synthetic muted text')
    await quiet(1)
    await ui.getByRole('button', { name: 'Conversation details, files and settings', exact: true }).click()
    await notification.selectOption('all')
    await until(() => notification.isEnabled(), 'Unmute change did not finish')
    await ui.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await openSettings()
    await settings().getByRole('button', { name: 'Revoke all wake permissions for this identity', exact: true }).click()
    await until(async () => !(await settings().getByRole('checkbox', { name: 'Wake for Synthetic Bob', exact: true }).isChecked()), 'Revocation did not finish')
    await closeSettings()
    await send('Synthetic revoked text')
    await quiet(1)
    assert.deepEqual(errors, [])
    console.log('PASS actual local Serotine UI and encrypted relay: default off, setup suppression, accepted generic wake, reload dedup, mute, revocation; fake sink only')
  } finally {
    await browser?.close()
    server.kill('SIGTERM')
    fs.closeSync(log)
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1 })
