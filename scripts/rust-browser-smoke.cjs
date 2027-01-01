#!/usr/bin/env node
/* eslint-disable no-console */
/** Actual static browser UI against an isolated local Rust relay. No production
 * URLs, connected identities, or user data are accepted by this harness. */
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const net = require('node:net')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { randomBytes } = require('node:crypto')
const { chromium } = require('playwright')
const { runRuntimeProbes } = require('./rust-runtime-perf.cjs')
const { chooseFromAccount, chooseFromRow, chooseFromStart } = require('./inbox-smoke-support.cjs')

const root = path.resolve(__dirname, '..')
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const artifacts = process.env.SEROTINE_RUST_BROWSER_ARTIFACTS || fs.mkdtempSync(path.join(os.tmpdir(), 'serotine-rust-browser-'))
fs.mkdirSync(artifacts, { recursive: true })
let server, browser, origin, serverLog
const errors = [], apiFailures = [], stages = []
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
async function startServer() {
  const supplied = process.env.SEROTINE_TEST_URL || process.env.SEROTINE_RUST_TEST_ORIGIN
  if (supplied) return localOrigin(supplied)
  const port = await availablePort()
  const url = `http://127.0.0.1:${port}`
  const executable = process.env.SEROTINE_RUST_SERVER || path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug', process.platform === 'win32' ? 'serotine-server.exe' : 'serotine-server')
  assert.ok(fs.existsSync(executable), 'Build the native server first, or set SEROTINE_TEST_URL to an isolated running local instance.')
  assert.ok(fs.existsSync(path.join(root, 'dist/client/index.html')), 'Build the static browser first: node scripts/build-client.mjs')
  serverLog = fs.openSync(path.join(artifacts, 'server.log'), 'w')
  server = spawn(executable, ['--listen', `127.0.0.1:${port}`, '--public-origin', url,
    '--database', path.join(artifacts, 'relay.sqlite3'), '--objects', path.join(artifacts, 'objects'), '--assets', path.join(root, 'dist/client')],
  { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: 'false' }, stdio: ['ignore', serverLog, serverLog] })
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
async function newPage() {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'light', acceptDownloads: true })
  context.setDefaultTimeout(30_000)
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
      assert.equal(packet.version, 4, 'actual browser sends the existing v4 encrypted protocol')
      assert.ok(!body.data.encryptedData.includes('Rust browser smoke plaintext'), 'message plaintext must remain outside the relay request')
      transferred.encryptedEvents++
    } catch (error) { errors.push(`Relay wire: ${error.message}`) }
  })
  page.on('response', async response => {
    if (new URL(response.url()).origin === origin && response.url().includes('/api/') && response.status() >= 500) {
      apiFailures.push(`${new URL(response.url()).pathname}: ${response.status()}`)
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
  await page.locator('.welcome[data-serotine-view="rust"]').waitFor()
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

async function main() {
  origin = await startServer()
  await waitForServer()
  const runtime = process.env.SEROTINE_RUST_BROWSER_RUNTIME || 'native'
  assert.ok(['native', 'worker'].includes(runtime))
  if (runtime === 'worker') assert.ok(process.env.SEROTINE_TEST_URL || process.env.SEROTINE_RUST_TEST_ORIGIN, 'Supply an isolated local Worker origin')
  const runtimePerf = await runRuntimeProbes({ origin, runtime, assetRoot: path.join(root, 'dist/client') })
  fs.writeFileSync(path.join(artifacts, 'runtime-perf.json'), JSON.stringify(runtimePerf, null, 2) + '\n')
  passed('Static asset integrity, security headers and local HTTP performance probes')
  browser = await launchBrowser()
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
  await a.getByRole('alert').filter({ hasText: 'This contact has no post-quantum keys yet.' }).waitFor()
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
  await chooseFromAccount(b, 'Backups and linked devices')
  const security = b.getByRole('dialog')
  await security.getByRole('button', { name: 'Security', exact: true }).click()
  await security.getByRole('button', { name: 'Check key registration', exact: true }).click()
  await security.getByText('Your post-quantum keys are registered and verified on this relay. Contacts can retry sending.', { exact: true }).waitFor()
  await b.keyboard.press('Escape')
  await security.waitFor({ state: 'hidden' })
  await addContact(b, alice, 'Alice')
  await a.getByRole('button', { name: 'Failed · Retry', exact: true }).click()
  await waitMessage(b, message)
  assert.equal(await b.getByRole('region', { name: 'Conversation messages', exact: true }).getByText(message, { exact: true }).count(), 1)
  passed('pre-PQ identity opens unchanged, enrolls and receives the original held message after UI Retry')
  const reply = `${message} reply`
  await send(b, reply)
  await waitMessage(a, reply)
  assert.ok(transferred.encryptedEvents > 0)
  await a.locator('.chat-row[data-serotine-view="rust"]').first().waitFor({ state: 'attached' })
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
  fs.writeFileSync(path.join(artifacts, 'result.json'), JSON.stringify({ success: true, stages, transferred, browserErrors: errors, apiFailures }, null, 2) + '\n')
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
  if (browser) await browser.close()
  if (server && server.exitCode === null) {
    server.kill('SIGINT')
    await Promise.race([once(server, 'exit'), pause(5000)])
    if (server.exitCode === null) server.kill('SIGKILL')
  }
  if (serverLog !== undefined) fs.closeSync(serverLog)
})
