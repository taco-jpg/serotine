/* Real static web UI. No relay, account server, simulated transport or ICE service. */
const assert = require('node:assert/strict')
const { createServer } = require('node:http')
const { readFileSync, existsSync } = require('node:fs')
const { resolve, extname, sep } = require('node:path')
const { pathToFileURL } = require('node:url')
const { once } = require('node:events')
const { chromium } = require('playwright')
const { chooseFromStart } = require('./inbox-smoke-support.cjs')
const testDownload = process.argv.includes('--download')
const inbox = process.argv.includes('--inbox')
const dist = resolve(__dirname, inbox || testDownload ? '../dist/client' : '../dist/peer')
const portable = process.argv.includes('--portable')
const noIce = process.argv.includes('--no-ice')
const blocked = [], errors = []
const button = (page, name) => page.getByRole('button', { name, exact: true })
const types = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.html': 'text/html' }
const server = createServer((req, res) => {
  const file = resolve(dist, '.' + new URL(req.url, 'http://localhost').pathname)
  if (inbox && req.url.startsWith('/api/')) {
    // The regular inbox still attempts account sync and call availability.
    // No service can answer those requests in this test.
    res.writeHead(503, { 'Content-Type': 'application/json' }).end('{"success":false,"error":"Relay offline"}')
    return
  }
  if (req.method !== 'GET' || !file.startsWith(dist + sep) || req.url.startsWith('/api/')) {
    blocked.push(req.method + ' ' + req.url.slice(0, 14)); res.writeHead(404).end(); return
  }
  const path = existsSync(file) ? file : resolve(dist, 'index.html')
  res.writeHead(200, { 'Content-Type': types[extname(path)] || 'application/octet-stream' })
  res.end(readFileSync(path))
})

async function create(browser, origin) {
  // Headless Chromium can suppress host candidates without prior media
  // permission. Only this isolated fixture sees a fake microphone. The
  // peer app must pair by data channel without capturing media.
  const context = await browser.newContext({ permissions: noIce ? [] : ['microphone'] })
  await context.addInitScript(() => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => {
      throw new Error('Peer pairing must not request media')
    }
  })
  const page = await context.newPage()
  page.setDefaultTimeout(25_000)
  page.on('pageerror', e => errors.push(e.message))
  page.on('websocket', socket => {
    if (!inbox || new URL(socket.url()).pathname !== '/api/calls/socket') blocked.push('WebSocket ' + new URL(socket.url()).pathname)
  })
  page.on('request', req => {
    const url = new URL(req.url())
    if (inbox && url.origin === origin && url.pathname.startsWith('/api/')) {
      const action = req.postDataJSON()?.action
      if (url.pathname === '/api/relay' && ['keys:publish', 'event:sync', 'message:inbox'].includes(action)) return
      if (url.pathname === '/api/calls' && typeof action === 'string' && action.startsWith('call:')) return
      blocked.push(url.pathname + ' ' + action)
      return
    }
    if (req.method() !== 'GET' || url.pathname.startsWith('/api/') ||
        (/^https?:$/.test(url.protocol) && (portable || url.origin !== origin))) blocked.push(req.method() + ' ' + url.protocol)
  })
  await page.goto(portable ? origin : origin + '/login')
  await button(page, 'Create my identity').click()
  await page.getByRole('heading', { name: 'Start a conversation' }).waitFor()
  if (!inbox) await page.locator('[title="Peer to peer · no relay"]').waitFor()
  const address = await page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey)
  assert.match(address, /^04[0-9a-f]{128}$/)
  return { page, address }
}
async function add({ page }, { address }, name) {
  await chooseFromStart(page, 'Add contact')
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Address or invite link', { exact: true }).fill(address)
  await dialog.locator('#contact-name').fill(name)
  if (inbox) await dialog.getByRole('checkbox', { name: /Pair by code/ }).check()
  await button(dialog, 'Add contact').click()
  await button(page, 'Pair devices').waitFor()
}
async function existingChat({ page, address }) {
  // Return to regular delivery, then enter code pairing via the existing chat.
  await button(page, 'Delivery settings').click()
  await button(page, 'Use encrypted relay for new messages').click()
  await button(page, 'Pair devices').waitFor({ state: 'detached' })
  await page.locator('button[title="More options"][aria-label^="Options for"]').click()
  await page.getByRole('menuitem', { name: 'Delivery settings' }).click()
  const settings = page.getByRole('dialog')
  await button(settings, 'Pair devices').click()
  await settings.getByRole('checkbox', { name: /verified this contact/ }).waitFor()
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey), address)
}
async function pair({ page }, open = true) {
  if (open) await button(page, 'Pair devices').click()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('checkbox', { name: /verified this contact/ }).check()
  return dialog
}
async function acknowledged(from, text) {
  // Rendering on the recipient can precede the signed acknowledgement.
  // Finish that send before starting another transfer or disconnecting.
  const row = from.page.locator('div[id^="message-"]').filter({ has: from.page.getByText(text, { exact: true }) })
  await row.locator('[data-delivery="delivered"], [data-delivery="read"]').first().waitFor({ state: 'attached' })
}
async function send(from, to, text) {
  await from.page.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await button(from.page, 'Send message').click()
  await to.page.getByText(text, { exact: true }).first().waitFor()
  await acknowledged(from, text)
}
async function main() {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const site = 'http://127.0.0.1:' + server.address().port
  let origin = portable ? pathToFileURL(resolve(dist, '../Serotine.html')).href : site
  let browser, savedCopy
  try {
    browser = await chromium.launch({ headless: true, executablePath: process.env.SEROTINE_CHROMIUM_PATH || undefined,
      args: ['--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--disable-dev-shm-usage', '--use-fake-device-for-media-stream'] })
    if (testDownload) {
      assert.ok(portable, 'test the downloaded file with --portable')
      const page = await browser.newPage()
      await page.goto(site + '/login')
      const result = page.waitForEvent('download')
      await page.getByRole('link', { name: 'Download the peer edition' }).click()
      const file = await result
      assert.equal(file.suggestedFilename(), 'Serotine.html')
      const copy = await file.path()
      assert.ok(readFileSync(copy).equals(readFileSync(resolve(dist, '../Serotine.html'))))
      // Playwright's internal path has no extension. Restore the suggested
      // filename so Chromium handles the file as HTML on both platforms.
      const folder = require('node:fs').mkdtempSync(resolve(require('node:os').tmpdir(), 'serotine-peer-'))
      savedCopy = folder
      await file.saveAs(resolve(folder, 'Serotine.html'))
      origin = pathToFileURL(resolve(folder, 'Serotine.html')).href
      await page.close()
      console.log('PASS regular login serves the exact standalone file')
    }
    const [alice, bob] = await Promise.all([create(browser, origin), create(browser, origin)])
    await Promise.all([add(alice, bob, 'Bob'), add(bob, alice, 'Alice')])
    if (inbox) await existingChat(alice)
    else for (const { page } of [alice, bob]) {
      assert.equal(page.url(), portable ? origin : origin + '/login', 'contact addresses stay out of the URL')
    }
    const [a, b] = await Promise.all([pair(alice, !inbox), pair(bob)])
    const code = dlg => dlg.getByLabel('Your connection code')
    const enter = async (dlg, input) => {
      await dlg.getByLabel('Contact’s connection code').fill(input)
      await button(dlg, 'Use code').click()
    }
    await enter(b, 'invalid')
    await b.getByRole('alert').waitFor()
    console.log('PASS independent identities, contacts and bad-code rejection')
    await button(a, 'Create connection code').click()
    if (noIce) {
      await a.getByRole('alert').waitFor()
      assert.match(await a.getByRole('alert').innerText(), /candidate|route/i)
      assert.equal(await code(a).count(), 0)
      console.log('PASS unavailable ICE is visible and no code or automatic fallback is offered')
    } else {
      await enter(b, await code(a).inputValue())
      await enter(a, await code(b).inputValue())
      for (const dlg of [a, b]) await button(dlg, 'Back to chat').click()
      await send(alice, bob, 'Encrypted direct hello')
      await send(bob, alice, 'Direct reply')
      const name = 'direct.txt'
      await alice.page.getByLabel('Direct file, up to 2 MiB').setInputFiles({ name, mimeType: 'text/plain', buffer: Buffer.from('Direct attachment') })
      await bob.page.getByText(name, { exact: true }).first().waitFor()
      await acknowledged(alice, name)
      await button(bob.page, 'Connection details').click()
      await button(b, 'Disconnect').click()
      await button(alice.page, 'Pair devices').waitFor()
      await bob.page.reload()
      await button(bob.page, 'Pair devices').waitFor()
      await bob.page.getByText('Encrypted direct hello', { exact: true }).first().waitFor()
      if (inbox) {
        assert.equal(await bob.page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey), bob.address)
        await button(bob.page, 'Delivery settings').click()
        await button(bob.page, 'Use encrypted relay for new messages').click()
        await button(bob.page, 'Pair devices').waitFor({ state: 'detached' })
        await bob.page.getByText('Encrypted direct hello', { exact: true }).first().waitFor()
      } else assert.equal(bob.page.url(), portable ? origin : origin + '/login')
      console.log('PASS real WebRTC, signed pairing, two-way encrypted messages, file, disconnect and local history')
    }
    assert.deepEqual(blocked, [])
    assert.deepEqual(errors, [])
    console.log(inbox ? 'PASS regular inbox without server signaling, contact registration, key lookup, message or file relay'
      : 'PASS zero API, WebSocket, external HTTP and write requests')
  } finally {
    await browser?.close()
    server.closeAllConnections()
    server.close()
    if (savedCopy) require('node:fs').rmSync(savedCopy, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
