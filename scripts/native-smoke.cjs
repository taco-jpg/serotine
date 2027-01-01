const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const path = require('node:path')
const http = require('node:http')
const { chromium } = require('playwright')
const { chooseFromAccount } = require('./inbox-smoke-support.cjs')
const previewURL = process.env.SEROTINE_NATIVE_TEST_URL
if (previewURL) assert.match(previewURL, /^http:\/\/127\.0\.0\.1:\d+$/)

async function testRelay({path,method,headers,bodyBase64}) {
  assert.ok(/^\/api\/[a-z0-9/-]+$/.test(path))
  const request = await fetch(previewURL + path, { method, headers: { ...headers, origin: previewURL },
    body: bodyBase64 && Buffer.from(bodyBase64,'base64'), redirect: 'error' })
  return { status: request.status, headers: { 'content-type': request.headers.get('content-type') },
    bodyBase64: Buffer.from(await request.arrayBuffer()).toString('base64') }
}

async function run() {
  const directory = path.resolve(__dirname, '../native/web/dist')
  let snapshot = null, writes = 0
  const errors = []
  const server = http.createServer(async (request, response) => {
    try {
      const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname)
      const relative = pathname === '/' || pathname.startsWith('/chat') || pathname === '/login' ? 'index.html' : pathname.slice(1)
      const filename = path.resolve(directory, relative)
      if (!filename.startsWith(directory + path.sep)) { response.writeHead(403).end(); return }
      response.setHeader('Content-Type', ({ '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' })[path.extname(filename)] || 'application/octet-stream')
      response.end(await fs.readFile(filename))
    } catch { response.writeHead(404).end() }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  let browser
  async function open(width = 1280) {
    const context = await browser.newContext({ viewport: { width, height: 800 } })
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort())
    if (previewURL) await context.exposeFunction('testRelay', testRelay)
    await context.exposeFunction('readNativeSnapshot', () => snapshot)
    await context.exposeFunction('writeNativeSnapshot', value => { snapshot = value; writes++ })
    await context.addInitScript(() => {
      window.serotineNative = {
        platform: 'test', getInfo: async () => ({ platform: 'test', version: '0.1.0', relayOrigin: 'https://relay.example.com', backgroundSync: false }),
        readSnapshot: () => window.readNativeSnapshot(), writeSnapshot: ({ value }) => window.writeNativeSnapshot(value),
        request: window.testRelay || (async () => ({ status: 503, headers: { 'content-type': 'application/json' }, bodyBase64: btoa(JSON.stringify({ success: false, error: 'Offline test relay.' })) })),
        saveFile: async () => ({ saved: true }), openBackup: async () => null, openExternal: async () => {}, onResume: () => () => {},
      }
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    await page.goto(origin)
    return { context, page }
  }
  // Saving is delayed on purpose, so wait for the envelope itself rather than for the page.
  async function saved(contains, message) {
    for (const deadline = Date.now() + 10000; !(snapshot && contains(snapshot)); await new Promise(resolve => setTimeout(resolve, 50))) assert(Date.now() < deadline, message)
  }
  try {
    browser = await chromium.launch({ executablePath: process.env.SEROTINE_CHROMIUM_PATH || undefined, headless: true, args: ['--no-sandbox'] })
    let { context, page } = await open()
    await page.getByRole('button', { name: 'Create my identity' }).click()
    await page.getByRole('main').getByRole('link', { name: 'Message yourself', exact: true }).waitFor()
    assert.equal(await page.locator("html").getAttribute("data-serotine-client-engine"), "rust-wasm")
    assert(writes > 1 && snapshot.includes('serotine_identity'), 'Created identity must be in native persisted snapshot')
    const publicKey = await page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey)
    await page.getByRole('main').getByRole('link', { name: 'Message yourself', exact: true }).click()
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Native durable offline smoke')
    await page.getByRole('button', { name: 'Send message', exact: true }).click()
    await page.getByRole('region', { name: 'Conversation messages', exact: true }).getByText('Native durable offline smoke', { exact: true }).waitFor()
    await saved(value => value.includes('Native durable offline smoke'), 'Message must be in native snapshot before next process')
    await context.close()
    // New browser context has NO WebView storage: native envelope is authoritative.
    ;({ context, page } = await open(390))
    await page.getByRole('button', { name: 'Open messages', exact: true }).waitFor()
    assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('serotine_identity_v2')).publicKey), publicKey)
    await page.getByRole('button', { name: 'Open messages', exact: true }).click()
    await page.getByRole('region', { name: 'Conversation messages', exact: true }).getByText('Native durable offline smoke', { exact: true }).waitFor()
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), 'Native narrow layout must fit viewport')
    await context.close()
    // A restored legacy database can upgrade while a settings save enumerates
    // it. Exercise the bundled persistence code with real Chromium IndexedDB.
    ;({ context, page } = await open())
    await page.getByRole('button', { name: 'Open messages', exact: true }).waitFor()
    const migrationName = `serotine-file-bank:04${'c'.repeat(128)}`
    await page.evaluate(async name => {
      const open = version => new Promise((resolve, reject) => {
        const request = indexedDB.open(name, version)
        request.onupgradeneeded = () => {
          const db = request.result
          if (version === 1) db.createObjectStore('files', { keyPath: 'id' })
          else {
            const metadata = db.createObjectStore('metadata', { keyPath: 'id' })
            const blobs = db.createObjectStore('blobs', { keyPath: 'id' })
            const row = request.transaction.objectStore('files').get('migration-fixture')
            row.onsuccess = () => {
              const { blob, ...entry } = row.result
              metadata.add(entry); blobs.add({ id: entry.id, blob })
              db.deleteObjectStore('files')
            }
          }
        }
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
      const legacy = await open(1)
      const tx = legacy.transaction('files', 'readwrite')
      const done = new Promise((resolve, reject) => { tx.oncomplete = resolve; tx.onabort = () => reject(tx.error) })
      const blob = new Blob(['preserved through upgrade'], { type: 'text/plain' })
      tx.objectStore('files').add({ id: 'migration-fixture', name: 'migration.txt', mime: blob.type,
        size: blob.size, createdAt: 123, lastModified: 123, blob })
      await done; legacy.close()
      const enumerate = indexedDB.databases.bind(indexedDB)
      indexedDB.databases = async () => {
        const stale = await enumerate()
        indexedDB.databases = enumerate
        const upgraded = await open(2)
        upgraded.close()
        return stale
      }
      localStorage.setItem('serotine:migration-smoke', 'capture must survive upgrade')
    }, migrationName)
    await saved(envelope => {
      const value = JSON.parse(envelope)
      return value.databases.some(db => db.name === migrationName && db.version === 2)
        && value.local.some(([key]) => key === 'serotine:migration-smoke')
    }, 'The upgraded database must reach the native snapshot')
    assert.equal(await page.locator('[data-native-error-code]').count(), 0, 'A concurrent upgrade must not freeze the app')
    await context.close()
    ;({ context, page } = await open())
    await page.getByRole('button', { name: 'Open messages', exact: true }).waitFor()
    assert.equal(await page.evaluate(name => new Promise((resolve, reject) => {
      const opening = indexedDB.open(name)
      opening.onerror = () => reject(opening.error)
      opening.onsuccess = () => {
        const db = opening.result, tx = db.transaction('blobs', 'readonly')
        const row = tx.objectStore('blobs').get('migration-fixture')
        row.onerror = () => reject(row.error)
        row.onsuccess = () => { db.close(); row.result.blob.text().then(resolve, reject) }
      }
    }), migrationName), 'preserved through upgrade', 'Migrated file bytes must survive fresh-WebView restore')
    await context.close()
    if (previewURL) {
      ;({ context, page } = await open())
      await page.getByRole('button', { name: 'Open messages', exact: true }).click()
      const security = async () => {
        await chooseFromAccount(page, 'Backups and linked devices')
        const dialog = page.getByRole('dialog')
        await dialog.getByRole('button', { name: 'Security', exact: true }).click()
        return dialog
      }
      const dialog = await security()
      const password = require('node:crypto').randomBytes(20).toString('hex')
      await dialog.getByLabel('V5 backup password', { exact: true }).fill(password)
      await dialog.getByLabel('Confirm v5 backup password', { exact: true }).fill(password)
      await dialog.getByText('This is a test identity.', { exact: false }).click()
      await dialog.getByRole('button', { name: 'Back up and link v5' }).click()
      await dialog.getByText('V5 linked on this device', { exact: true }).waitFor({ timeout: 60000 })
      const device = await dialog.locator('section[aria-label="V5 preview"] .code').innerText()
      assert.match(device, /^[a-f0-9]{64}$/)
      await saved(text => text.includes('serotine-v5:'+publicKey), 'Device vault missing from native host')
      await context.close()
      ;({ context, page } = await open())
      await page.getByRole('button', { name: 'Open messages', exact: true }).click()
      const restored = await security()
      await restored.getByRole('button', { name: 'Check linked v5 devices' }).click()
      await restored.getByText(device, { exact: true }).waitFor()
      process.stdout.write('PASS Installed preview verified the same encrypted vault after a complete WebView restart\n')
      await context.close()
    }
    const good = snapshot
    snapshot = '{corrupt'
    ;({ context, page } = await open())
    await page.getByRole('heading', { name: 'Serotine could not open its saved data.' }).waitFor()
    assert.equal(await page.getByRole('button', { name: 'Create my identity' }).count(), 0)
    assert.equal(snapshot, '{corrupt', 'Corrupt native data must never be silently replaced')
    await context.close()
    snapshot = good
    assert.deepEqual(errors, [])
    process.stdout.write('Native renderer smoke passed: identity durability, message persistence, fresh-WebView restore, concurrent database upgrade with preserved file bytes, narrow layout, and corrupt-data fail-closed startup.\n')
  } finally { await browser?.close(); await new Promise(resolve => server.close(resolve)) }
}
run().catch(error => { console.error(error); process.exitCode = 1 })
