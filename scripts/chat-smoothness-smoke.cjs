/* eslint-disable no-console */
/* global Fixture */
/** Checks that a long conversation stays usable: no scroll jumps around very tall messages, no
 * repeated blocking work while idle with profile pictures, and a theme that survives full storage.
 * Uses made-up people and the built client in dist/client. */
const assert = require("node:assert/strict"), fs = require("node:fs"), http = require("node:http"), path = require("node:path")
const { chromium } = require("playwright"), esbuild = require("esbuild")
const root = path.resolve(__dirname, ".."), dist = path.resolve(root, process.argv[2] || "dist/client")
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".json": "application/json" }

async function main() {
  const server = http.createServer((request, response) => {
    let file = path.join(dist, new URL(request.url, "http://localhost").pathname)
    if (!file.startsWith(dist) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(dist, "index.html")
    response.writeHead(200, { "content-type": types[path.extname(file)] || "application/octet-stream" })
    fs.createReadStream(file).pipe(response)
  })
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve))
  const origin = `http://127.0.0.1:${server.address().port}`
  const fixture = (await esbuild.build({ stdin: { contents: 'export * from "./lib/messaging"; export * from "./lib/messaging-store"; export * from "./lib/identity"; export * from "./lib/profile-media"; export * from "./lib/profiles"', resolveDir: root }, bundle: true, write: false, platform: "browser", format: "iife", globalName: "Fixture", tsconfig: path.join(root, "tsconfig.json") })).outputFiles[0].text
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({ viewport: { width: 1000, height: 620 }, colorScheme: "dark" })
    await context.route("**/api/**", async route => {
      let body = {}
      try { body = route.request().postDataJSON() || {} } catch { /* Not every request has a body. */ }
      await route.fulfill({ json: body.action === "event:sync" ? { success: true, messages: [], nextCursor: body.data?.after || 0, hasMore: false }
        : ["message:inbox", "message:list"].includes(body.action) ? { success: true, messages: [], nextCursor: null }
          : body.action === "signal:read" ? { success: true, signal: null } : { success: true } })
    })
    const page = await context.newPage(), errors = []
    page.on("pageerror", error => errors.push(error.message))
    await page.goto(`${origin}/login`)
    await page.addScriptTag({ content: fixture })
    const peer = await page.evaluate(async () => {
      const identity = async () => {
        const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits", "deriveKey"])
        return { version: 2, publicKey: Array.from(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)), n => n.toString(16).padStart(2, "0")).join(""), privateKey: await crypto.subtle.exportKey("jwk", keys.privateKey) }
      }
      const picture = async seed => {
        const canvas = document.createElement("canvas"), size = 192
        canvas.width = canvas.height = size
        const draw = canvas.getContext("2d"), pixels = draw.createImageData(size, size)
        crypto.getRandomValues(new Uint8Array(pixels.data.buffer, 0, 50000))
        for (let i = 0; i < pixels.data.length; i++) { if (i >= 50000) pixels.data[i] = i * seed & 255; if (i % 4 === 3) pixels.data[i] = 255 }
        draw.putImageData(pixels, 0, 0)
        return Fixture.prepareProfileMedia(new File([await new Promise(resolve => canvas.toBlob(resolve, "image/png"))], "a.png", { type: "image/png" }), "avatar")
      }
      const own = await identity(), friends = await Promise.all(Array.from({ length: 6 }, identity)), other = friends[0]
      const now = Date.now(), version = { revision: now * 1000, device: crypto.randomUUID() }, records = []
      const add = async (author, recipient, kind, payload, timestamp, delivered) => {
        const event = await Fixture.signMessagingEvent({ version: 3, id: crypto.randomUUID(), author: author.publicKey, conversationId: recipient.publicKey, recipients: [recipient.publicKey], kind, payload, timestamp }, author)
        records.push({ key: Fixture.eventStorageKey(event), event, local: author === own, delivered, receivedAt: timestamp })
      }
      for (let i = 0; i < 400; i++) {
        const lines = { 330: 300, 350: 110, 365: 300 }[i]
        const content = lines ? Array.from({ length: lines }, (_, n) => `Line ${n} of a long message`).join("\n").slice(0, 8000) : `Short note ${i}`
        const mine = i % 3 === 0 || i < 380
        await add(mine ? own : other, mine ? other : own, "message", { content }, now - (400 - i) * 6e5, mine ? [other.publicKey] : [])
      }
      const values = { avatar: await picture(3), displayName: "Me" }, text = JSON.stringify(values), total = Math.ceil(text.length / 24000)
      for (const friend of friends) for (let index = 0; index < total; index++) await add(own, friend, "profile", { profile: { version: 1, type: "data", token: crypto.randomUUID(), transfer: crypto.randomUUID(), index, total, revision: version.revision - 1, device: version.device, data: text.slice(index * 24000, (index + 1) * 24000) } }, now - 5000, [friend.publicKey])
      const each = value => Object.fromEntries(friends.map(friend => [friend.publicKey, value]))
      localStorage.setItem(Fixture.profileStorageKey(own.publicKey), JSON.stringify({ ...version, values, valuesVersion: version, grants: each(["avatar"]), grantVersions: each(version), grantConfirmedAt: each(now) }))
      const cache = {}
      for (const [i, friend] of friends.entries()) cache[friend.publicKey] = { ...version, values: { avatar: await picture(i + 5) }, receivedAt: now - 1000 + i }
      localStorage.setItem(Fixture.profileCacheKey(own.publicKey), JSON.stringify(cache))
      const db = await new Promise((resolve, reject) => {
        const request = indexedDB.open(`serotine-events:${own.publicKey}`, 1)
        request.onupgradeneeded = () => { request.result.createObjectStore("events", { keyPath: "key" }); request.result.createObjectStore("metadata") }
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
      })
      const tx = db.transaction(["events", "metadata"], "readwrite")
      for (const record of records) tx.objectStore("events").put(record)
      tx.objectStore("metadata").put(Fixture.defaultMessagingPreferences(), "preferences")
      await new Promise(resolve => { tx.oncomplete = resolve }); db.close()
      localStorage.setItem("serotine_identity_v2", JSON.stringify(own)); localStorage.setItem("theme", "dark")
      Fixture.saveContacts(own.publicKey, friends.map((friend, i) => ({ pub: friend.publicKey, alias: `Friend ${i}` })))
      return other.publicKey
    })
    await page.goto(`${origin}/chat/${peer}`)
    const list = page.locator(".thread-list")
    await list.waitFor(); await page.waitForTimeout(3000)

    await page.evaluate(() => { window.blocked = []; new PerformanceObserver(entries => window.blocked.push(...entries.getEntries().map(entry => Math.round(entry.duration)))).observe({ entryTypes: ["longtask"] }) })
    await page.waitForTimeout(11_000)
    const blocked = await page.evaluate(() => window.blocked)
    assert.ok(blocked.reduce((sum, ms) => sum + ms, 0) < 300, `an idle conversation kept the page busy: ${blocked}`)
    console.log("PASS An idle conversation with pictures leaves the page free")

    const box = await list.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    const look = () => page.evaluate(() => {
      const scroller = document.querySelector(".thread-list"), top = scroller.getBoundingClientRect().top
      return { left: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight, top: scroller.scrollTop, rows: Object.fromEntries([...scroller.querySelectorAll("[data-item-index]")].map(row => [row.dataset.itemIndex, row.getBoundingClientRect().top - top])) }
    })
    const scroll = async (delta, steps) => {
      await page.waitForTimeout(150) // The last step of the previous sweep has to land first.
      let before = await look(), tested = 0
      for (let step = 0; step < steps; step++) {
        await page.mouse.wheel(0, delta); await page.waitForTimeout(25)
        const after = await look(), row = Object.keys(after.rows).find(index => index in before.rows)
        if (row) {
          const moved = (before.rows[row] - after.rows[row]) * Math.sign(delta)
          assert.ok(moved > -4 && moved < Math.abs(delta) * 4, `scrolling by ${delta} moved the text by ${moved} at step ${step}`)
          tested++
        }
        before = after
        if (delta > 0 ? after.left < 2 : after.top <= 0) break
      }
      assert.ok(tested > 0, "the scroll was measured")
    }
    // Leave the end first: that step hands the position over to the reader.
    await page.mouse.wheel(0, -200); await page.waitForTimeout(400)
    for (let round = 0; round < 34; round++) { await scroll(-400, 5); await scroll(40, 5) }
    await scroll(160, 260)
    console.log("PASS Scrolling either way past very tall messages never jumps")

    // Following a link to a message happens once; later activity must not pull the reader back to it.
    await page.addScriptTag({ content: fixture })
    await page.evaluate(async () => {
      const own = JSON.parse(localStorage.getItem("serotine_identity_v2")).publicKey
      window.location.hash = `message-${(await Fixture.getStoredEvents(own)).find(record => record.event.payload.content === "Short note 340").event.id}`
    })
    await page.waitForTimeout(1500)
    for (let i = 0; i < 20; i++) { await page.mouse.wheel(0, 200); await page.waitForTimeout(20) }
    await page.waitForTimeout(300)
    const reading = (await look()).top
    await page.evaluate(async peer => {
      const own = JSON.parse(localStorage.getItem("serotine_identity_v2"))
      const event = await Fixture.signMessagingEvent({ version: 3, id: crypto.randomUUID(), author: own.publicKey, conversationId: peer, recipients: [peer], kind: "message", payload: { content: "Sent from another tab" }, timestamp: Date.now() }, own)
      await Fixture.saveStoredEvent(own.publicKey, { key: Fixture.eventStorageKey(event), event, local: true, delivered: [peer], receivedAt: Date.now() })
    }, peer)
    await page.waitForTimeout(1500)
    const later = (await look()).top
    assert.ok(Math.abs(later - reading) < 4, `new activity moved the reader from ${reading} to ${later}`)
    console.log("PASS New activity never pulls the reader back to a linked message")

    await page.evaluate(() => {
      for (let size = 1e6, n = 0; size >= 1; size = Math.floor(size / 10)) for (;;) { try { localStorage.setItem(`fill${n}`, "x".repeat(size)); n++ } catch { break } }
      for (let text = localStorage.getItem("fill0"); ;) { text += "x"; try { localStorage.setItem("fill0", text) } catch { break } }
    })
    await page.getByRole("button", { name: "Account and settings" }).click()
    await page.getByRole("menuitemradio", { name: "Light" }).click()
    await page.waitForTimeout(300); await page.reload(); await page.waitForTimeout(1000)
    assert.equal(await page.evaluate(() => document.documentElement.classList.contains("dark")), false, "Light must survive a reload")
    console.log("PASS A chosen theme survives a reload with full storage")

    // Menus and dialogs are opened once out of sight while nothing happens. Nobody may ever notice.
    await page.addInitScript(() => {
      window.warmUp = { places: 0, noticed: [] }
      const look = () => {
        for (const layer of document.querySelectorAll('[role="menu"], [data-slot="dialog-content"]')) if (getComputedStyle(layer).visibility !== "hidden" || !layer.closest("[inert]")) window.warmUp.noticed.push("shown")
        if (document.activeElement?.closest("[inert]")) window.warmUp.noticed.push("focused")
      }
      new MutationObserver(changes => {
        for (const change of changes) for (const node of change.addedNodes) if (node.nodeType === 1 && node.inert && node.parentElement === document.body) window.warmUp.places++
        look()
      }).observe(document, { childList: true, subtree: true })
      document.addEventListener("focusin", look, true)
    })
    await page.goto(`${origin}/chat/${peer}`)
    const field = page.getByRole("textbox", { name: "Message", exact: true })
    await field.fill("half a thought")
    await page.waitForFunction(() => window.warmUp.places >= 4, null, { timeout: 15000 })
    await page.waitForTimeout(600)
    assert.deepEqual(await page.evaluate(() => ({ ...window.warmUp, left: document.querySelectorAll("body > [inert], [role='menu'], [data-radix-focus-guard]").length })), { places: 4, noticed: [], left: 0 })
    assert.equal(await field.evaluate(element => element === document.activeElement && element.selectionStart === element.value.length && element.value === "half a thought"), true, "typing goes on where it was")
    await field.fill("")

    // A key pressed in the very moment one of them is there still does its own job.
    await page.addInitScript(() => {
      window.escapes = []
      addEventListener("keydown", event => { if (event.key === "Escape") window.escapes.push(event.defaultPrevented) })
      new MutationObserver(() => {
        if (document.querySelector("body > [inert] [role='menu'], body > [inert] [role='dialog']")) document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }))
      }).observe(document, { childList: true, subtree: true })
    })
    await page.reload()
    await page.waitForFunction(() => window.warmUp.places >= 4, null, { timeout: 15000 })
    await page.waitForTimeout(600)
    const escapes = await page.evaluate(() => window.escapes)
    assert.ok(escapes.length >= 4 && escapes.every(taken => !taken), `Escape was taken by something nobody can see: ${escapes}`)
    console.log("PASS Menus and dialogs are made ready without showing, taking the focus or staying behind")
    assert.deepEqual(errors, [])
  } finally { await browser.close(); server.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
