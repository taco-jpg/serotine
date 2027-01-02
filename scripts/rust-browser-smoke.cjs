#!/usr/bin/env node
/* eslint-disable no-console */
/** Actual static browser UI against an isolated local Rust relay. No production
 * URLs, connected identities, or user data are accepted by this harness. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { execFileSync, spawn } = require('node:child_process')
const { once } = require('node:events')
const { createHash, randomBytes } = require('node:crypto')
const { chromium } = require('playwright')
const { runRuntimeProbes } = require('./rust-runtime-perf.cjs')
const { chooseFromAccount, chooseFromRow, chooseFromStart } = require('./inbox-smoke-support.cjs')

const v5 = process.env.SEROTINE_V5_PREVIEW === '1'
const migration = process.env.SEROTINE_V5_MIGRATION === '1'
const canary = process.env.SEROTINE_TEST_CANARY === '1'
const testCalls = migration && process.env.SEROTINE_TEST_CALLS === '1'
let beforeMigration = migration && process.env.SEROTINE_V5_RELAY_ONLY !== '1'
const root = path.resolve(__dirname, '..')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const artifacts = process.env.SEROTINE_RUST_BROWSER_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-rust-browser-'))
fs.mkdirSync(artifacts, { recursive: true })
let server, browser, origin, serverLog, observerTimer
const errors = [], apiFailures = [], proxyDrops = [], stages = []
const rustRuntime = process.env.SEROTINE_RUST_BROWSER_RUNTIME || 'native'
const localWorker = beforeMigration && rustRuntime === 'worker' ? require('./rust-worker-smoke.cjs') : null
const transferred = { encryptedEvents: 0, fileChunks: 0 }

function localOrigin(value) {
  const url = new URL(value)
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname), 'Browser tests require an isolated loopback relay.')
  assert.equal(url.username + url.password + url.search + url.hash, '', 'Use a plain local origin without credentials or parameters.')
  assert.equal(url.pathname, '/', 'Use the relay origin without a path.')
  return url.origin
}
async function availablePort() {
  const listener = net.createServer()
  listener.listen(0, '127.0.0.1')
  await once(listener, 'listening')
  const port = listener.address().port
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
  return port
}
async function startServer(samePort) {
  if (localWorker) {
    assert.ok(process.env.SEROTINE_TEST_V4_CONFIG && !process.env.SEROTINE_TEST_URL)
    return localWorker.startLocal(beforeMigration ? process.env.SEROTINE_TEST_V4_CONFIG : 'wrangler.rust.toml')
  }
  const supplied = process.env.SEROTINE_TEST_URL || process.env.SEROTINE_RUST_TEST_ORIGIN
  if (supplied) return localOrigin(supplied)
  const port = samePort || await availablePort()
  const url = `http://127.0.0.1:${port}`
  const executable = process.env.SEROTINE_RUST_SERVER || path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug', process.platform === 'win32' ? 'serotine-server.exe' : 'serotine-server')
  assert.ok(fs.existsSync(executable), 'Build the native server first, or set SEROTINE_TEST_URL to an isolated running local instance.')
  assert.ok(fs.existsSync(path.join(root, 'dist/client/index.html')), 'Build the static browser first: node scripts/build-client.mjs')
  serverLog = fs.openSync(path.join(artifacts, 'server.log'), 'w')
  server = spawn(executable, ['--listen', `127.0.0.1:${port}`, '--public-origin', url,
    '--database', path.join(artifacts, 'relay.sqlite3'), '--objects', path.join(artifacts, 'objects'),
    '--assets', beforeMigration ? process.env.SEROTINE_TEST_V4_ASSETS : path.join(root, 'dist/client')],
  { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: 'false',
    ...(beforeMigration ? { SEROTINE_V5_MIGRATION: '0', SEROTINE_V5_PREVIEW: '0', SEROTINE_V5_WITNESS_KEYS: '' } : {}) }, stdio: ['ignore', serverLog, serverLog] })
  server.on('error', error => errors.push(`Server launch: ${error.message}`))
  return url
}
async function waitForServer() {
  for (const until = Date.now() + 30_000; Date.now() < until;) {
    if (server?.exitCode !== null && server?.exitCode !== undefined) throw new Error(`Local server exited: ${server.exitCode}`)
    try { if ((await fetch(origin, { signal: AbortSignal.timeout(2000) })).ok) return } catch { /* local startup */ }
    await pause(200)
  }
  throw new Error('The local Rust relay did not become ready.')
}
function passed(stage) { stages.push(stage); console.log(`PASS ${stage}`) }
async function newPage(legacy = false) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', acceptDownloads: true })
  context.setDefaultTimeout(v5 ? 60_000 : 30_000)
  // This suite needs no external content. It never queries GIPHY, AI, STUN,
  // external URLs, or a production messaging service.
  await context.route('**/*', route => {
    const url = new URL(route.request().url())
    if (url.origin !== origin && /^https?:$/.test(url.protocol)) return route.abort('blockedbyclient')
    return route.continue()
  })
  const page = await context.newPage()
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    const url = new URL(request.url())
    if (url.origin !== origin) return
    if (url.pathname === '/api/files' && request.method() === 'PUT') transferred.fileChunks++
    if (url.pathname !== '/api/relay' || request.method() !== 'POST') return
    try {
      const body = request.postDataJSON()
      if (body.action !== 'event:send') return
      const packet = JSON.parse(body.data.encryptedData)
      const expectV5 = v5 && !beforeMigration && !legacy
      assert.equal(packet.version, expectV5 ? 5 : 4, 'unexpected Serotine protocol')
      if (expectV5) {
        assert.equal(JSON.parse(packet.header).version, 5)
        assert.equal(packet.id, body.data.id)
        assert.equal(packet.recipient, body.data.recipientPubKey)
        assert.equal(packet.sender, body.proof.publicKey)
      }
      assert.ok(!body.data.encryptedData.includes('Rust browser smoke plaintext'), 'message plaintext must remain outside the relay request')
      transferred.encryptedEvents++
    } catch (error) { errors.push(`Relay wire: ${error.message}`) }
  })
  page.on('response', async response => {
    if (new URL(response.url()).origin === origin && response.url().includes('/api/') && response.status() >= 500) {
      // `wrangler dev` puts its own proxy before the Worker. When their local connection drops, the
      // proxy answers 503 in the Worker's place, without the security headers Serotine puts on every
      // reply. A deployed Worker has no such proxy, and the app retries, so that is only reported.
      const failure = `${new URL(response.url()).pathname}: ${response.status()}`
      const headers = response.headers()
      if (rustRuntime === 'worker' && response.status() === 503 && headers['retry-after'] === '0' && !headers['x-content-type-options']) proxyDrops.push(failure)
      else apiFailures.push(failure)
    }
  })
  return page
}
async function createIdentity(page, visit = true) {
  if (visit) await page.goto(`${origin}/login`)
  await page.getByRole('heading', { name: 'Join Serotine', exact: true }).waitFor()
  await page.getByRole('button', { name: 'Create my identity', exact: true }).click()
  await page.waitForURL(`${origin}/chat`)
  await page.getByRole('heading', { name: 'Start a conversation', exact: true }).waitFor()
  await page.locator('[title="Inbox connected"]').waitFor()
  await page.locator('main').getByRole('button', { name: 'Invite a friend', exact: true }).click()
  const invite = await page.getByLabel('Your invite link', { exact: true }).inputValue()
  const address = new URLSearchParams(new URL(invite).hash.slice(1)).get('invite')
  assert.match(address, /^04[0-9a-f]{128}$/)
  await page.keyboard.press('Escape')
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  return address
}
async function addContact(page, address, name) {
  await chooseFromStart(page, 'Add contact')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Address or invite link', { exact: true }).fill(address)
  await dialog.locator('#contact-name').fill(name)
  await dialog.getByRole('button', { name: 'Add contact', exact: true }).click()
  await page.waitForURL(`${origin}/chat/${address}`)
  await page.getByRole('heading', { name, exact: true }).waitFor()
}
async function send(page, message) {
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill(message)
  await page.getByRole('button', { name: 'Send message', exact: true }).click()
}
async function waitMessage(page, message) {
  await page.getByRole('region', { name: 'Conversation messages', exact: true }).getByText(message, { exact: true }).waitFor()
}
async function tabBadge(page, unread) {
  await page.waitForFunction(expected => {
    const href = document.querySelector('link[data-serotine-tab-icon]')?.getAttribute('href')
    if (!href?.startsWith('data:image/svg+xml,')) return false
    const svg = decodeURIComponent(href.slice('data:image/svg+xml,'.length))
    return svg.includes('<circle ') === expected &&
      document.title === (expected ? '• ' : '') + 'Serotine | Secure Communication'
  }, unread)
  const link = page.locator('link[data-serotine-tab-icon]')
  assert.equal(await link.count(), 1, 'one managed favicon per document')
  const href = await link.getAttribute('href')
  const svg = decodeURIComponent(href.slice('data:image/svg+xml,'.length))
  const base = fs.readFileSync(path.join(root, 'public/serotine-icon.svg'), 'utf8').trim()
  assert.equal(svg.replace(/<circle[^>]*\/>/, ''), base, 'both states use the same public mark')
  assert.ok(await page.evaluate(async value => {
    const image = new Image()
    image.src = value
    await image.decode()
    return image.naturalWidth > 0 && image.naturalHeight > 0
  }, href), 'browser decodes the local SVG under the application CSP')
  return href
}
async function downloadBytes(page, name) {
  const pending = page.waitForEvent('download')
  await page.getByLabel(`Download ${name}`, { exact: true }).click()
  const download = await pending
  assert.equal(download.suggestedFilename(), name)
  const stream = await download.createReadStream()
  assert.ok(stream, 'download produced a readable stream')
  const chunks = []
  for await (const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}
async function launchBrowser() {
  const options = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu', '--no-zygote'] }
  if (testCalls) options.args.push('--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required')
  if (process.env.SEROTINE_CHROMIUM_PATH) return chromium.launch({ ...options, executablePath: process.env.SEROTINE_CHROMIUM_PATH })
  // Let Playwright select its matching full browser or headless-shell install.
  // An executablePath() existence check alone misses shell-only installations.
  try { return await chromium.launch(options) } catch (error) {
    if (!String(error.message).includes("Executable doesn't exist")) throw error
    const installed = chromium.executablePath()
    const fallback = fs.existsSync(installed) ? installed : fs.existsSync('/usr/bin/chromium') ? '/usr/bin/chromium' : undefined
    if (!fallback) throw error
    return chromium.launch({ ...options, executablePath: fallback })
  }
}

async function linkPreview(page) {
  await chooseFromAccount(page, 'Backups and linked devices')
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Security', exact: true }).click()
  const password = randomBytes(18).toString('hex')
  await dialog.getByLabel('V5 backup password', { exact: true }).fill(password)
  await dialog.getByLabel('Confirm v5 backup password', { exact: true }).fill(password)
  await dialog.getByText('This is a test identity.', { exact: false }).click()
  const download = page.waitForEvent('download')
  await dialog.getByRole('button', { name: 'Back up and link v5' }).click()
  const saved = await download
  assert.equal(saved.suggestedFilename(), 'serotine-before-v5.json')
  await dialog.getByText('V5 linked on this device', { exact: true }).waitFor()
  await page.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  return { file: await saved.path(), password }
}
async function exercisePreview() {
  const a = await newPage(), b = await newPage()
  const [alice,bob] = await Promise.all([createIdentity(a), createIdentity(b)])
  const [,backup] = await Promise.all([linkPreview(a), linkPreview(b)])
  const observers = JSON.parse(process.env.SEROTINE_TEST_WITNESSES || '[]')
  let previous = Promise.resolve()
  function witness(addresses) {
    // A slow CI host can exceed the one-minute proof lifetime. Keep the
    // observers running while testing, using the actual freshness policy.
    clearTimeout(observerTimer)
    if (!observers.length) return previous
    const next = previous.catch(() => {}).then(async () => {
      const { observe } = await import('./v5-witness.mjs')
      await Promise.all(observers.map(dir => observe(dir, origin, addresses)))
    })
    previous = next
    observerTimer = setTimeout(() => {
      witness(addresses).catch(error => errors.push('Witness update: ' + error.message))
    }, 20000)
    return next
  }
  await witness([alice,bob])
  if (observers.length) passed('Independent observers validated and persisted both signed directory histories')
  passed('Verified recovery exports and signed v5 enrollment')
  await Promise.all([addContact(a,bob,'Bob'),addContact(b,alice,'Alice')])
  const message = 'Rust browser smoke plaintext ' + Date.now()
  await send(a, message + ' initial')
  await waitMessage(b, message + ' initial')
  // Keep the first receipt separate from the deliberately interrupted send.
  await a.getByText(/^(Delivered|Read)$/).last().waitFor()
  await b.context().setOffline(true)
  await witness([alice,bob])
  // Simulate an accepted send whose acknowledgement never reaches the UI.
  // Other sends (receipts and profile updates) can interleave. Interrupt
  // only the UUID displayed on the exact optimistic message row.
  const outgoing = a.locator('div[id^="message-"]').filter({ has: a.getByText(message, { exact: true }) })
  let sent
  const dropped = []
  const intercept = async route => {
    const body = route.request().postDataJSON()
    if (body?.action !== 'event:send') return route.continue()
    if (await outgoing.getAttribute('id') !== 'message-' + body.data.id) return route.continue()
    if (!sent) {
      sent = body.data
      const accepted = await route.fetch()
      assert.ok(accepted.ok())
      await accepted.dispose()
      dropped.push(sent.id)
      return route.abort('failed')
    }
    if (body.data.id === sent.id) {
      assert.equal(body.data.encryptedData === sent.encryptedData, true, 'retry preserved the exact ciphertext')
      dropped.push(sent.id)
    }
    return route.continue()
  }
  await a.route('**/api/relay', intercept)
  await send(a,message)
  const retry = outgoing.getByRole('button', { name: 'Failed · Retry', exact: true })
  for (let i = 0; i < 300 && dropped.length < 2; i++) {
    if (await retry.isVisible()) { await retry.click(); break }
    await pause(100)
  }
  for (let i = 0; i < 150 && dropped.length < 2; i++) await pause(100)
  await b.context().setOffline(false)
  await waitMessage(b,message)
  assert.equal(dropped.length, 2)
  await a.unroute('**/api/relay', intercept)
  passed('Lost acknowledgement retried with identical ciphertext')
  await b.reload()
  await waitMessage(b,message)
  await send(b,message+' reply')
  await waitMessage(a,message+' reply')
  assert.ok(transferred.encryptedEvents >= 2)
  passed('SPQR exchange in both directions, durable reload and encrypted headers')
  const c = await newPage()
  await c.goto(origin + '/login')
  await c.getByRole('button', { name: 'I have a backup', exact: true }).click()
  await c.locator('input[type=file]').setInputFiles(backup.file)
  await c.locator('input[type=password]').fill(backup.password)
  await c.getByRole('button', { name: 'Restore backup', exact: true }).click()
  await c.waitForURL(origin+'/chat')
  await linkPreview(c)
  await witness([alice,bob])
  await addContact(c,alice,'Alice')
  await send(a,message+' to both devices')
  await Promise.all([b,c].map(p=>waitMessage(p,message+' to both devices')))
  await send(c,message+' from the new device')
  await Promise.all([a,b].map(p=>waitMessage(p,message+' from the new device')))
  passed('New device from backup, per-device recipient and outgoing copies')
  await chooseFromAccount(b, 'Backups and linked devices')
  const dialog = b.getByRole('dialog')
  await dialog.getByRole('button', { name: 'Security', exact: true }).click()
  await dialog.getByRole('button', { name: 'Check linked v5 devices' }).click()
  const remove = dialog.getByRole('button', { name: 'Remove device', exact: true })
  await remove.click()
  const confirm = dialog.getByRole('button', { name: 'Confirm removal', exact: true })
  await confirm.click()
  await confirm.waitFor({ state: 'hidden' })
  assert.equal(await remove.count(), 0)
  await b.keyboard.press('Escape')
  await dialog.waitFor({ state: 'hidden' })
  await witness([alice,bob])
  const afterRemoval = a.waitForRequest(r => r.url() === origin + '/api/relay' && r.postDataJSON()?.action === 'event:send')
  await send(a,message+' after removal')
  const packet = JSON.parse((await afterRemoval).postDataJSON().data.encryptedData)
  assert.equal(packet.targets.length, 1)
  await waitMessage(b,message+' after removal')
  passed('Revocation excluded the removed device from future packets')
  await c.context().close()
  await chooseFromStart(a, 'Create group chat')
  const group = a.getByRole('dialog')
  await group.getByRole('textbox', { name: 'Group name', exact: true }).fill('Preview group')
  await group.getByRole('checkbox', { name: /Bob/ }).check()
  await group.getByRole('button', { name: 'Create group', exact: true }).click()
  await a.waitForURL(url => decodeURIComponent(url.pathname).startsWith('/chat/group:'))
  await b.getByRole('button', { name: /1 message requests?/i }).first().click()
  await b.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click()
  await a.getByText('2 members · Encrypted', { exact: true }).first().waitFor()
  const stale = await b.evaluateHandle(async owner => {
    const read = req => new Promise((resolve,reject) => {
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    const db = await read(indexedDB.open('serotine-v5:' + owner))
    try {
      const key = await read(db.transaction('secrets').objectStore('secrets').get('key'))
      if (!(key instanceof CryptoKey) || key.extractable) throw new Error('Unexpected vault storage')
      return await read(db.transaction('state').objectStore('state').get('head'))
    } finally { db.close() }
  }, bob)
  await send(a, message+' group')
  await waitMessage(b, message+' group')
  passed('Signed group admission and encrypted group delivery')
  // Restore a valid but obsolete encrypted head in the disposable guest.
  // The next operation must stop before that head can be used for sending.
  await b.evaluate(async ({ owner, head }) => {
    const db = await new Promise((resolve,reject) => {
      const req = indexedDB.open('serotine-v5:' + owner)
      req.onsuccess = () => resolve(req.result)
      req.onerror = () => reject(req.error)
    })
    try {
      await new Promise((resolve,reject) => {
        const tx = db.transaction('state','readwrite')
        tx.oncomplete = resolve
        tx.onabort = () => reject(tx.error)
        tx.objectStore('state').put(head,'head')
      })
    } finally { db.close() }
  }, { owner: bob, head: stale })
  await stale.dispose()
  await chooseFromAccount(b, 'Backups and linked devices')
  await dialog.getByRole('button', { name: 'Security', exact: true }).click()
  await dialog.getByRole('button', { name: 'Check linked v5 devices' }).click()
  await dialog.getByText(/local v5 state is behind the relay/).waitFor()
  passed('Non-extractable web key and rollback detection after restoring an old encrypted checkpoint')
  assert.deepEqual(errors, [])
  assert.deepEqual(apiFailures, [])
}

async function restartRelay(accounts) {
  if (localWorker) await localWorker.stop()
  else {
    const exited = once(server, 'exit')
    server.kill('SIGINT')
    await exited
    fs.closeSync(serverLog)
    serverLog = undefined
  }
  beforeMigration = false
  if (canary) {
    if (accounts) process.env.SEROTINE_V5_CANARY_HASHES = accounts.map(
      address => createHash('sha256').update(address).digest('hex')).join(',')
    else delete process.env.SEROTINE_V5_CANARY_HASHES
    execFileSync(process.execPath, ['scripts/build-client.mjs'], { stdio: 'inherit', cwd: root })
    if (localWorker) execFileSync(process.execPath, ['scripts/build-worker.mjs'], { stdio: 'inherit', cwd: root })
  }
  assert.equal(await startServer(Number(new URL(origin).port)), origin)
  await waitForServer()
  if (localWorker) {
    const { identifyBuild, release, resolveV5Build } = await import('./v5-build-config.mjs')
    const { verifyDeployment } = await import('./verify-v5-deployment.mjs')
    const revision = process.env.WORKERS_CI_COMMIT_SHA ?? process.env.SEROTINE_BUILD_REVISION ?? 'local'
    const expected = identifyBuild(revision, resolveV5Build(process.env, release))
    await verifyDeployment(origin, expected)
    assert.equal(expected.split('/')[1], canary && accounts ? 'canary' : 'migration')
    passed('Worker and browser match the selected build, application and recovery assets')
  }
}

async function migrationGroup(a, b, restored, fresh, bob, carol, text) {
  // Get each device ID from its owner's UI. Assert exact routing on the
  // message UUID, excluding interleaved receipts and membership updates.
  async function devices(page) {
    await chooseFromAccount(page, 'Backups and linked devices')
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Security', exact: true }).click()
    await dialog.getByRole('button', { name: 'Check linked v5 devices' }).click()
    const section = dialog.getByRole('region', { name: 'V5 devices' })
    await section.getByText('This installation', { exact: true }).waitFor()
    return section
  }
  const close = async page => {
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
  }
  const bobDevices = await devices(b)
  const ids = (await bobDevices.locator('.code').allTextContents()).sort()
  assert.equal(ids.length, 2)
  const remaining = await bobDevices.locator('.well').filter({ hasText: 'This installation' }).locator('.code').innerText()
  await close(b)
  const other = await (await devices(fresh)).locator('.code').innerText()
  await close(fresh)
  await chooseFromStart(a, 'Create group chat')
  const group = a.getByRole('dialog')
  await group.getByRole('textbox', { name: 'Group name', exact: true }).fill('Migration group')
  for (const name of [/Bob/, /Carol/]) await group.getByRole('checkbox', { name }).check()
  await group.getByRole('button', { name: 'Create group', exact: true }).click()
  await a.waitForURL(url => decodeURIComponent(url.pathname).startsWith('/chat/group:'))
  const route = a.url()
  async function admit(page, members) {
    await page.getByRole('button', { name: /1 message requests?/i }).first().click()
    await page.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click()
    await a.getByText(members + ' members · Encrypted', { exact: true }).first().waitFor()
  }
  await admit(b, 2)
  await send(a, text + ' before Carol')
  await waitMessage(b, text + ' before Carol')
  await admit(fresh, 3)
  await fresh.getByText('3 members · Encrypted', { exact: true }).first().waitFor()
  assert.equal(await fresh.getByText(text + ' before Carol', { exact: true }).count(), 0)
  await restored.goto('about:blank')
  async function deliver(message, targets, refuseOne = false) {
    const row = a.locator('div[id^="message-"]').filter({ has: a.getByText(message, { exact: true }) })
    const sent = new Map()
    const attempts = []
    let refused = false
    const interrupt = async route => {
      const { action, data } = route.request().postDataJSON()
      if (action === 'event:send' && data.recipientPubKey === carol && !refused &&
          await row.getAttribute('id') === 'message-' + data.id) {
        refused = true
        return route.fulfill({ status: 409, json: { success: false, error: 'Test recipient temporarily unavailable.' } })
      }
      return route.continue()
    }
    const record = request => {
      if (request.url() !== origin + '/api/relay') return
      const body = request.postDataJSON()
      if (body.action !== 'event:send') return
      const packet = JSON.parse(body.data.encryptedData)
      sent.set(packet.id + '/' + packet.recipient, packet.targets)
      attempts.push(body)
    }
    a.on('request', record)
    if (refuseOne) await a.route('**/api/relay', interrupt)
    try {
      await send(a, message)
      await waitMessage(b, message)
      const id = (await row.getAttribute('id')).slice('message-'.length)
      if (refuseOne) {
        const retry = row.getByRole('button', { name: 'Failed · Retry', exact: true })
        await retry.waitFor()
        assert.ok(refused)
        assert.equal(await fresh.getByText(message, { exact: true }).count(), 0)
        await retry.click()
        await retry.waitFor({ state: 'hidden' })
      }
      await waitMessage(fresh, message)
      assert.deepEqual(sent.get(id + '/' + bob), targets)
      assert.deepEqual(sent.get(id + '/' + carol), [other])
      if (refuseOne) {
        const sends = recipient => attempts.filter(x => x.data.id === id && x.data.recipientPubKey === recipient)
        assert.equal(sends(bob).length, 1)
        const retried = sends(carol)
        assert.equal(retried.length, 2)
        assert.equal(retried[0].data.encryptedData === retried[1].data.encryptedData, true)
        assert.notEqual(retried[0].proof.nonce, retried[1].proof.nonce)
        passed('Partial group delivery retries only the refused member with identical ciphertext and a fresh proof')
      }
    } finally {
      a.off('request', record)
      if (refuseOne) await a.unroute('**/api/relay', interrupt)
    }
  }
  await deliver(text + ' group offline', ids, true)
  await restored.goto(route)
  await waitMessage(restored, text + ' group offline')
  passed('Three-member v5 group checks consent, two recipient rosters and offline linked-device delivery')
  await restored.goto('about:blank')
  const section = await devices(b)
  await section.getByRole('button', { name: 'Remove device', exact: true }).click()
  await section.getByRole('button', { name: 'Confirm removal', exact: true }).click()
  await section.getByRole('button', { name: 'Confirm removal', exact: true }).waitFor({ state: 'hidden' })
  assert.deepEqual(await section.locator('.code').allTextContents(), [remaining])
  await close(b)
  await deliver(text + ' group after removal', [remaining])
  passed('After revocation the same group targets both remaining installations and excludes the removed device')
}

async function migrationCall(a, b) {
  for (const page of [a, b]) {
    await page.context().grantPermissions(['microphone'], { origin })
    await page.evaluate(() => {
      const Peer = window.RTCPeerConnection
      window.testPeers = []
      window.RTCPeerConnection = class extends Peer {
        constructor(config) {
          if (config?.iceServers?.length) throw Error('Local call requires host candidates only')
          super(config)
          window.testPeers.push(this)
        }
      }
    })
  }
  const button = (page, name) => page.getByRole('button', { name, exact: true }).first()
  await button(a, 'Voice and video call options').click()
  await a.getByRole('menuitem', { name: 'Voice call', exact: true }).click()
  await button(a, 'Start call').click()
  await button(b, 'Answer').click()
  await button(b, 'Accept and connect').click()
  await Promise.all([a, b].map(page => page.waitForFunction(async () => {
    for (const pc of window.testPeers) for (const report of (await pc.getStats()).values()) {
      if (report.type === 'inbound-rtp' && report.kind === 'audio' && report.packetsReceived > 0) return true
    }
    return false
  }, null, { polling: 250, timeout: 30000 })))
  await button(a, 'End call').click()
  for (const page of [a, b]) {
    await button(page, 'Dismiss call status').click()
    await page.reload()
    await page.locator('[title="Inbox connected"]').waitFor()
  }
  passed('Migrated accounts connect a local voice call with bidirectional RTP and simulated microphones')
}

async function exerciseMigration() {
  assert.ok((server || localWorker) && beforeMigration, 'Migration must start on an isolated v4 installation')
  const a = await newPage(), b = await newPage()
  const alice = await createIdentity(a), bob = await createIdentity(b)
  await addContact(a,bob,'Bob')
  await addContact(b,alice,'Alice')
  const prior = 'Rust browser smoke plaintext before upgrade ' + Date.now()
  await send(a, prior)
  await waitMessage(b, prior)
  await a.getByText(/^(Delivered|Read)$/).last().waitFor()
  await b.goto('about:blank')
  const retained = prior + ' while away'
  // A receipt or capability update can also produce an event:send response.
  // Keep the browser open until the relay accepts this exact message UUID.
  const outgoing = a.locator('div[id^="message-"]').filter({ has: a.getByText(retained, { exact: true }) })
  const accepted = a.waitForResponse(async response => {
    if (response.url() !== origin + '/api/relay') return false
    const body = response.request().postDataJSON()
    return body?.action === 'event:send' && await outgoing.getAttribute('id') === 'message-' + body.data.id
  })
  await send(a, retained)
  assert.equal((await (await accepted).json()).success, true)
  await a.goto('about:blank')
  passed('Two real v4 browser identities, saved history and a retained delivery')
  await restartRelay([alice, bob])
  let control
  if (canary) {
    const first = await newPage(true), second = await newPage(true)
    const one = await createIdentity(first), two = await createIdentity(second)
    await addContact(first, two, 'Second')
    await addContact(second, one, 'First')
    await send(first, prior + ' control')
    await waitMessage(second, prior + ' control')
    // Keep this unselected v4 sender open across the global cutoff.
    await second.context().setOffline(true)
    await first.goto('about:blank')
    control = { first, second, one, two }
    passed('Two unselected accounts can still exchange v4 messages during the canary')
  }
  const dirs = JSON.parse(process.env.SEROTINE_TEST_WITNESSES)
  const { pollWitness } = await import('./v5-witness.mjs')
  let observing = true, observation
  async function observeBoth() {
    try {
      for (const dir of dirs) {
        const page = await pollWitness(dir,origin)
        if (page.failed) errors.push('Witness failed to verify the migration')
      }
    } catch (e) { errors.push(e.message) }
    if (observing) observerTimer = setTimeout(() => { observation = observeBoth() },1200)
  }
  await observeBoth()
  try {
    async function upgrade(page, owner, peer, restored = false, history = prior) {
      if (peer) await page.goto(origin + '/chat/' + peer)
      await page.getByRole('heading',{name:'Upgrade to Serotine v5'}).waitFor()
      const address = () => page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey)
      owner ??= await address()
      assert.match(owner, /^04[0-9a-f]{128}$/)
      const password = randomBytes(20).toString('hex')
      await page.getByLabel('Backup password',{exact:true}).fill(password)
      await page.getByLabel('Confirm backup password',{exact:true}).fill(password)
      const download = page.waitForEvent('download', {timeout: 90000})
      await page.getByRole('button',{name:'Save encrypted backup'}).click()
      const file = await (await download).path()
      const picker = page.getByLabel('Saved recovery file')
      const finish = page.getByRole('button',{name:'Verify and upgrade this device'})
      await picker.setInputFiles({ name: 'wrong.json', mimeType: 'application/json', buffer: Buffer.from('{}') })
      await finish.click()
      await page.getByText(/This copy differs/).waitFor()
      const marker = 'serotine_v5_required:' + owner
      assert.equal(await page.evaluate(k => localStorage.getItem(k), marker), restored ? '5' : null)
      await picker.setInputFiles(file)
      await finish.click()
      await page.locator('[title="Inbox connected"]').waitFor({ timeout: 120000 })
      assert.equal(await page.evaluate(k => localStorage.getItem(k), marker), '5:linked')
      assert.equal(await address(), owner)
      if (peer) await waitMessage(page, history)
      return { file, password, owner }
    }
    const backup = await upgrade(b, bob, alice)
    await waitMessage(b, retained)
    await upgrade(a, alice, bob)
    passed('Mismatched file refused, both addresses preserved and offline v4 inbox recovered')
    await send(a,prior + ' after')
    await waitMessage(b,prior + ' after')
    await b.reload()
    await b.locator('[title="Inbox connected"]').waitFor()
    await send(b,prior + ' reply')
    await waitMessage(a,prior + ' reply')
    passed('Bidirectional v5 messages and durable enrollment across reload with automatic witness polling')
    if (testCalls) await migrationCall(a, b)
    const tab = await a.context().newPage()
    tab.on('pageerror', error => errors.push(error.message))
    await tab.goto(origin + '/chat/' + bob)
    await tab.locator('[title="Inbox connected"]').waitFor()
    const concurrent = [prior + ' tab one', prior + ' tab two']
    await Promise.all([send(a, concurrent[0]), send(tab, concurrent[1])])
    await Promise.all(concurrent.map(message => waitMessage(b, message)))
    await tab.close()
    await a.reload()
    await Promise.all(concurrent.map(message => waitMessage(a, message)))
    passed('Concurrent sends from two tabs on one installation survive delivery and reload')
    // Open the saved download in a clean browser with no prior IndexedDB.
    const restored = await newPage()
    await restored.goto(origin + '/login')
    await restored.getByRole('button', { name: 'I have a backup', exact: true }).click()
    await restored.locator('input[type=file]').setInputFiles(backup.file)
    await restored.locator('input[type=password]').fill(backup.password)
    await restored.getByRole('button', { name: 'Restore backup', exact: true }).click()
    await restored.waitForURL(origin + '/chat')
    await upgrade(restored, bob, alice, true)
    await waitMessage(restored, retained)
    await send(restored, prior + ' recovered')
    await Promise.all([a, b].map(p => waitMessage(p, prior + ' recovered')))
    passed('Saved migration backup restores the original address and retained history on a new installation')
    await restored.goto('about:blank')
    await send(a, prior + ' offline v5')
    await waitMessage(b, prior + ' offline v5')
    await restored.goto(origin + '/chat/' + alice)
    await waitMessage(restored, prior + ' offline v5')
    passed('Both linked devices received the new v5 event, including the returning offline installation')
    if (control) {
      // Quiesce the observers and the test pages before changing the bundle.
      observing = false
      clearTimeout(observerTimer)
      await observation
      await Promise.all([a,b,restored].map(page => page.goto('about:blank')))
      await restartRelay()
      observing = true
      await observeBoth()
      const stale = control.second
      const old = prior + ' stale v4'
      const row = stale.locator('div[id^="message-"]').filter({ has: stale.getByText(old, { exact: true }) })
      await stale.context().setOffline(false)
      const refused = stale.waitForResponse(async response => {
        if (response.url() !== origin + '/api/relay') return false
        const body = response.request().postDataJSON()
        return body?.action === 'event:send' && await row.getAttribute('id') === 'message-' + body.data.id
      })
      await send(stale, old)
      const result = await (await refused).json()
      assert.equal(result.success, false)
      assert.match(result.error, /complete the v5 upgrade/)
      await stale.goto('about:blank')
      passed('A still-open v4 sender is refused after the full cutoff')
      await a.goto(origin + '/chat/' + bob)
      await b.goto(origin + '/chat/' + alice)
      await waitMessage(a, prior + ' recovered')
      await waitMessage(b, prior + ' offline v5')
      await send(b, prior + ' after retirement')
      await waitMessage(a, prior + ' after retirement')
      await upgrade(control.first, control.one, control.two, false, prior + ' control')
      assert.equal(await control.first.getByText(old, { exact: true }).count(), 0)
      passed('Full migration preserves both canary accounts and upgrades a returning v4 account')
    }
    const fresh = await newPage()
    await fresh.goto(origin + '/login')
    await fresh.getByRole('button', { name: 'Create my identity', exact: true }).click()
    await fresh.waitForURL(origin + '/chat')
    const { owner: carol } = await upgrade(fresh)
    await addContact(fresh, alice, 'Alice')
    await addContact(a, carol, 'Carol')
    await send(fresh, prior + ' fresh')
    await waitMessage(a, prior + ' fresh')
    passed('Fresh account completes recovery verification and sends to a migrated contact')
    const filename = 'v5-migration.bin', original = randomBytes(75_000)
    await a.getByLabel('Choose attachments', { exact: true }).setInputFiles({ name: filename, mimeType: 'application/octet-stream', buffer: original })
    await a.getByRole('button', { name: 'Send message', exact: true }).click()
    await waitMessage(fresh, filename)
    assert.deepEqual(await downloadBytes(fresh, filename), original)
    assert.ok(transferred.fileChunks > 0)
    passed('Migrated-to-fresh encrypted attachment round trip matches all 75000 bytes')
    await migrationGroup(a, b, restored, fresh, bob, carol, prior)
    assert.deepEqual(errors, [])
    assert.deepEqual(apiFailures, [])
  } finally { observing = false; clearTimeout(observerTimer); await observation }
}

async function main() {
  origin = await startServer()
  await waitForServer()
  if (v5 && process.env.SEROTINE_V5_RELAY_ONLY === '1') return require('./v5-relay-check.cjs')(origin)
  if (migration) { browser = await launchBrowser(); return exerciseMigration() }
  if (v5 && process.env.SEROTINE_TEST_INSTALLED === '1') {
    const child = spawn(process.execPath, [path.join(root,'scripts/native-smoke.cjs')], { cwd: root, stdio: 'inherit',
      env: { ...process.env, SEROTINE_NATIVE_TEST_URL: origin } })
    const [status] = await once(child, 'exit')
    assert.equal(status, 0, 'Installed preview smoke test failed')
    return
  }
  const runtime = rustRuntime
  assert.ok(['native', 'worker'].includes(runtime))
  if (runtime === 'worker') assert.ok(process.env.SEROTINE_TEST_URL || process.env.SEROTINE_RUST_TEST_ORIGIN, 'Supply an isolated local Worker origin')
  const runtimePerf = await runRuntimeProbes({ origin, runtime, assetRoot: path.join(root, 'dist/client') })
  fs.writeFileSync(path.join(artifacts, 'runtime-perf.json'), JSON.stringify(runtimePerf, null, 2) + '\n')
  passed('Static asset integrity, security headers and local HTTP performance probes')
  browser = await launchBrowser()
  if (v5) return exercisePreview()
  const a = await newPage()
  await a.goto(origin)
  await a.getByRole('heading', { name: /The server only gets the shadow\./, level: 1 }).waitFor()
  assert.equal(await a.locator('link[data-serotine-tab-icon]').getAttribute('href'), '/serotine-icon.svg')
  const initialIcon = await a.request.get(origin + '/serotine-icon.svg')
  assert.ok(initialIcon.ok(), 'plain favicon is served with the browser app')
  assert.match(initialIcon.headers()['content-type'] || '', /image\/svg\+xml/)
  assert.match(await a.locator('body').evaluate(element => getComputedStyle(element).fontFamily), /Hanken Grotesk/)
  const marker = `document-${Date.now()}`
  await a.evaluate(value => { window.__serotineSmokeDocument = value }, marker)
  const modified = await a.getByRole('link', { name: 'Create your identity', exact: true }).first().evaluate(element => {
    let prevented
    const observe = event => { prevented = event.defaultPrevented; event.preventDefault() }
    document.addEventListener('click', observe, { once: true })
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ctrlKey: true }))
    return prevented
  })
  assert.equal(modified, false, 'Ctrl-click retains the browser’s new-tab behavior')
  await a.getByRole('link', { name: 'Create your identity', exact: true }).first().click()
  await a.waitForURL(`${origin}/login`)
  assert.equal(await a.evaluate(() => window.__serotineSmokeDocument), marker, 'internal link uses client routing')
  const alice = await createIdentity(a, false)
  const b = await newPage()
  // Reproduce the persisted identity from the pre-PQ client without contacting
  // a real service or starting an old build against the upgraded relay.
  const oldPair = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveKey', 'deriveBits'])
  const bob = Buffer.from(await crypto.subtle.exportKey('raw', oldPair.publicKey)).toString('hex')
  const legacyBob = { version: 2, publicKey: bob, privateKey: await crypto.subtle.exportKey('jwk', oldPair.privateKey) }
  assert.notEqual(alice, bob)
  passed('landing, CSS/fonts, real anchors, client navigation, isolated synthetic identities')

  await addContact(a, bob, 'Bob')
  const message = `Rust browser smoke plaintext ${Date.now()}`
  await send(a, message)
  const held = a.getByRole('alert').filter({ hasText: 'This relay returned no post-quantum keys' })
  await held.waitFor()
  await held.getByText('Compare address and relay', { exact: true }).click()
  await held.getByText(bob, { exact: true }).waitFor()
  await held.getByText(origin, { exact: true }).waitFor()
  const originalRowId = await a.locator('div[id^="message-"]').filter({ has: a.getByText(message, { exact: true }) }).getAttribute('id')
  assert.match(originalRowId, /^message-[0-9a-f-]{36}$/)
  const submitted = []
  a.on('request', request => {
    if (new URL(request.url()).pathname !== '/api/relay') return
    const body = request.postDataJSON()
    if (body.action === 'event:send' && 'message-' + body.data.id === originalRowId) submitted.push(body.data.id)
  })
  await b.addInitScript(identity => {
    if (!localStorage.getItem('serotine_identity_v2')) localStorage.setItem('serotine_identity_v2', JSON.stringify(identity))
  }, legacyBob)
  await b.goto(`${origin}/chat`)
  await b.locator('[title="Inbox connected"]').waitFor()
  const migrated = await b.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('serotine_identity_v2'))
    return { address: saved.publicKey, seedBytes: atob(saved.privateKey.serotinePQ).length }
  })
  assert.deepEqual(migrated, { address: bob, seedBytes: 64 })
  await a.bringToFront()
  const retryHeld = a.getByRole('button', { name: 'Retry held sends', exact: true })
  await retryHeld.waitFor()
  await held.waitFor({ state: 'hidden' })
  assert.deepEqual(submitted, [], 'a successful key check must not replay the failed message')
  passed('An open chat replaces the stale missing-key warning after normal recipient registration')
  await b.bringToFront()
  await chooseFromAccount(b, 'Backups and linked devices')
  const security = b.getByRole('dialog')
  await security.getByRole('button', { name: 'Security', exact: true }).click()
  await security.getByRole('button', { name: 'Check key registration', exact: true }).click()
  await security.getByText('Your post-quantum keys are registered and verified on this relay. Contacts can retry sending.', { exact: true }).waitFor()
  const details = security.locator('details').filter({ hasText: 'Compare address and relay' })
  await details.locator('summary').click()
  await details.getByText(bob, { exact: true }).waitFor()
  await details.getByText(origin, { exact: true }).waitFor()
  await b.keyboard.press('Escape')
  await security.waitFor({ state: 'hidden' })
  await addContact(b, alice, 'Alice')
  await a.bringToFront()
  await retryHeld.click()
  await waitMessage(b, message)
  await retryHeld.waitFor({ state: 'hidden' })
  assert.deepEqual(submitted, [originalRowId.slice('message-'.length)], 'one retry of the original event')
  assert.equal(await b.getByRole('region', { name: 'Conversation messages', exact: true }).getByText(message, { exact: true }).count(), 1)
  passed('pre-PQ identity opens unchanged, enrolls and receives the original held message after UI Retry')
  const reply = `${message} reply`
  await send(b, reply)
  await waitMessage(a, reply)
  assert.ok(transferred.encryptedEvents > 0)
  passed('signed v4 encryption and bidirectional messages through the Rust relay')

  // SIP-4: actual unread model and UI, not notification permission or a
  // separately persisted unread counter. The same synthetic identities suffice.
  await a.bringToFront()
  await tabBadge(a, false)
  await chooseFromStart(a, 'Message yourself')
  await a.waitForURL(`${origin}/chat/${alice}`)
  await b.bringToFront()
  await send(b, 'Synthetic unread badge one')
  const badge = await tabBadge(a, true)
  await send(b, 'Synthetic unread badge two')
  await a.getByRole('heading', { name: 'Chats · 2 unread', exact: true }).waitFor({ state: 'attached' })
  assert.equal(await tabBadge(a, true), badge, 'second unread message does not redraw or reveal a count')
  await chooseFromStart(a, 'Create or join a community')
  await a.waitForURL(`${origin}/chat/communities`)
  assert.equal(await tabBadge(a, true), badge, 'unrelated chat routes retain the global indicator')
  // Exercise the existing account lifecycle events without changing or deleting
  // any identity. This stops and restarts only this isolated synthetic engine.
  await a.evaluate(() => window.dispatchEvent(new Event('serotine:identity-changing')))
  await tabBadge(a, false)
  await a.evaluate(() => window.dispatchEvent(new Event('serotine:identity-changed')))
  assert.equal(await tabBadge(a, true), badge, 'ready model restores the same indicator')
  // Same-document history navigation unmounts the chat layout, not the browser.
  await a.evaluate(() => {
    history.pushState(history.state, '', '/')
    window.dispatchEvent(new PopStateEvent('popstate'))
  })
  await a.getByRole('heading', { name: /The server only gets the shadow\./, level: 1 }).waitFor()
  await a.waitForFunction(() => document.title === 'Serotine — Private messaging for the people you choose' &&
    !decodeURIComponent(document.querySelector('link[data-serotine-tab-icon]').getAttribute('href')).includes('<circle '))
  assert.equal(await a.evaluate(() => window.__serotineSmokeDocument), marker)
  await a.goBack()
  await a.waitForURL(`${origin}/chat/communities`)
  assert.equal(await tabBadge(a, true), badge)
  await a.bringToFront()
  await a.locator(`a[href="/chat/${bob}"]:visible`).first().click()
  await waitMessage(a, 'Synthetic unread badge two')
  await tabBadge(a, false)
  passed('SIP-4 plain favicon, aggregate unread dot/title, route and identity cleanup, and clearing on read')

  const draft = 'Unsent navigation draft'
  await a.getByRole('textbox', { name: 'Message', exact: true }).fill(draft)
  const bobRow = a.locator('.chat-row', { has: a.locator(`a[href="/chat/${bob}"]`) })
  await bobRow.hover()
  await chooseFromRow(a, bobRow, 'Archive chat')
  await a.getByRole('button', { name: 'Archived', exact: true }).click()
  const archivedView = a.getByRole('heading', { name: 'Archived', exact: true, level: 3 })
  await archivedView.waitFor()
  await bobRow.getByRole('link').click()
  await a.waitForURL(`${origin}/chat/${bob}`)
  await chooseFromStart(a, 'Message yourself')
  await a.waitForURL(`${origin}/chat/${alice}`)
  await archivedView.waitFor() // The chat layout keeps its state while conversations change.
  await a.goBack()
  await a.waitForURL(`${origin}/chat/${bob}`)
  await archivedView.waitFor()
  assert.equal(await a.getByRole('textbox', { name: 'Message', exact: true }).inputValue(), draft)
  assert.equal(await a.evaluate(() => window.__serotineSmokeDocument), marker)
  await bobRow.hover()
  await chooseFromRow(a, bobRow, 'Restore to inbox')
  await a.getByRole('button', { name: 'Inbox', exact: true }).click()
  await a.getByRole('textbox', { name: 'Message', exact: true }).fill('')
  passed('persistent chat provider, Back navigation, preserved local drafts')

  const filename = 'rust-browser-smoke.bin'
  const original = randomBytes(75_000)
  await a.getByLabel('Choose attachments', { exact: true }).setInputFiles({ name: filename, mimeType: 'application/octet-stream', buffer: original })
  await a.getByRole('button', { name: 'Send message', exact: true }).click()
  await b.getByRole('region', { name: 'Conversation messages', exact: true }).getByText(filename, { exact: true }).waitFor()
  assert.deepEqual(await downloadBytes(b, filename), original)
  assert.ok(transferred.fileChunks > 0, 'browser uses staged ciphertext uploads against the Rust file service')
  await b.reload()
  await b.getByRole('heading', { name: 'Alice', exact: true }).waitFor()
  await waitMessage(b, message)
  assert.deepEqual(await downloadBytes(b, filename), original)
  passed('staged encrypted file upload, byte-exact download, reload and cached-file persistence')

  await chooseFromStart(a, 'Create or join a community')
  await a.waitForURL(`${origin}/chat/communities`)
  await a.getByRole('heading', { name: 'Communities', exact: true }).waitFor()
  await a.getByRole('button', { name: 'Create', exact: true }).click()
  const community = a.getByRole('dialog')
  await community.getByLabel('Name', { exact: true }).fill('Rust smoke community')
  await community.getByRole('button', { name: 'Create community', exact: true }).click()
  await community.waitFor({ state: 'hidden' })
  await a.getByLabel('Choose community', { exact: true }).waitFor()
  assert.match(await a.getByLabel('Choose community', { exact: true }).innerText(), /Rust smoke community/)
  assert.equal(await a.evaluate(() => window.__serotineSmokeDocument), marker)
  await a.reload()
  await a.getByLabel('Choose community', { exact: true }).waitFor()
  assert.match(await a.getByLabel('Choose community', { exact: true }).innerText(), /Rust smoke community/)
  passed('community route, creation, deep-link state and reload')

  await a.goto(`${origin}/chat/${bob}`)
  await a.getByRole('heading', { name: 'Bob', exact: true }).waitFor()
  await a.setViewportSize({ width: 390, height: 844 })
  const dimensions = await a.getByRole('textbox', { name: 'Message', exact: true }).evaluate(element => {
    const box = element.getBoundingClientRect()
    return { left: box.left, right: box.right, bottom: box.bottom, width: innerWidth, height: innerHeight, pageWidth: document.documentElement.scrollWidth }
  })
  assert.ok(dimensions.left >= 0 && dimensions.right <= dimensions.width + 1 && dimensions.bottom <= dimensions.height + 1, JSON.stringify(dimensions))
  assert.ok(dimensions.pageWidth <= dimensions.width + 1, 'mobile page does not overflow horizontally')
  await a.getByRole('link', { name: 'Back to conversations', exact: true }).click()
  await a.waitForURL(`${origin}/chat`)
  await a.locator(`a[href="/chat/${bob}"]:visible`).first().click()
  await a.getByRole('heading', { name: 'Bob', exact: true }).waitFor()
  await a.goto(`${origin}/chat/not-a-valid-address`)
  await a.getByRole('heading', { name: 'This address isn’t here.', exact: true }).waitFor()
  passed('mobile conversation/inbox navigation, viewport bounds and invalid-address route')

  assert.deepEqual(errors, [], 'no unhandled browser exceptions')
  assert.deepEqual(apiFailures, [], 'no server-side API failures')
  fs.writeFileSync(path.join(artifacts, 'result.json'), JSON.stringify({ success: true, stages, transferred, browserErrors: errors, apiFailures, proxyDrops }, null, 2) + '\n')
  if (proxyDrops.length) console.log(`INFO the local wrangler proxy dropped ${proxyDrops.length} request(s) before the Worker answered: ${proxyDrops.join(', ')}`)
  console.log(`PASS ${stages.length} browser integration stages; result: ${path.join(artifacts, 'result.json')}`)
}
main().catch(async error => {
  console.error(error.stack || error.message)
  if (errors.length) console.error('Browser errors:', errors)
  if (apiFailures.length) console.error('API failures:', apiFailures)
  if (browser) {
    for (const [index, context] of browser.contexts().entries()) {
      const page = context.pages()[0]
      if (!page) continue
      console.error(`Browser context ${index} URL: ${page.url()}`)
      try {
        const body = await page.locator('body').innerText()
        fs.writeFileSync(path.join(artifacts, `page-${index}.txt`), body)
        console.error(`Browser context ${index} body (first 8192 UTF-8 bytes):\n${Buffer.from(body).subarray(0, 8192).toString('utf8')}`)
      } catch (captureError) { console.error(`Browser context ${index} body unavailable: ${captureError.message}`) }
      try { await page.screenshot({ path: path.join(artifacts, `page-${index}.png`), fullPage: true }) } catch { /* closed page */ }
    }
  }
  console.error(`Debug artifacts: ${artifacts}`)
  process.exitCode = 1
}).finally(async () => {
  clearTimeout(observerTimer)
  if (browser) await browser.close()
  if (localWorker) await localWorker.close()
  if (server && server.exitCode === null) {
    server.kill('SIGINT')
    await Promise.race([once(server, 'exit'), pause(5000)])
    if (server.exitCode === null) server.kill('SIGKILL')
  }
  if (serverLog !== undefined) fs.closeSync(serverLog)
})
