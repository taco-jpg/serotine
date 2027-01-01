#!/usr/bin/env node
/* eslint-disable no-console */
/* global Fixture, engine */
/** A careless person at the keyboard: clicks, double-clicks, types, scrolls, drags, resizes, goes back
 * and reloads at random in the real app, against a local server and made-up people. Every action is
 * timed and checked. The same seed repeats the same choices.
 *
 *   node scripts/monkey.cjs --seed 7 --steps 150 [--start /chat] [--focus "Account and settings"]
 *     [--persona masher|puncher|typist|scroller|navigator|any] [--phone] [--dark] [--cpu 4] [--origin http://127.0.0.1:8787]
 *
 * As a module: const { openWorld } = require("./monkey.cjs"), then world.act("click", locator). */
const fs = require("node:fs"), os = require("node:os"), net = require("node:net"), path = require("node:path")
const { spawn } = require("node:child_process")
const { chromium } = require("playwright"), esbuild = require("esbuild")
const root = path.resolve(__dirname, "..")
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const random = seed => () => { seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }

async function startServer(directory = fs.mkdtempSync(path.join(os.tmpdir(), "serotine-monkey-")), fixedPort) {
  const port = fixedPort || await new Promise(resolve => { const probe = net.createServer().listen(0, "127.0.0.1", () => { const free = probe.address().port; probe.close(() => resolve(free)) }) })
  const origin = `http://127.0.0.1:${port}`
  const binary = process.env.SEROTINE_RUST_SERVER || ["release", "debug"].map(kind => path.join(root, "target", kind, "serotine-server")).find(file => fs.existsSync(file))
  if (!binary) throw new Error("Build the local server first: cargo build --release -p serotine-server")
  const log = fs.openSync(path.join(directory, "server.log"), "a")
  const child = spawn(binary, ["--listen", `127.0.0.1:${port}`, "--public-origin", origin, "--database", path.join(directory, "relay.sqlite3"), "--objects", path.join(directory, "objects"), "--assets", process.env.MONKEY_ASSETS || path.join(root, "dist/client")],
    { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: "false" }, stdio: ["ignore", log, log] })
  for (let i = 0; i < 150; i++) { try { if ((await fetch(origin)).ok) return { origin, stop: () => child.kill() } } catch { /* Still starting. */ } await pause(200) }
  child.kill(); throw new Error("The local server did not start.")
}

/** Everything a click can reach. */
const CONTROLS = "button, a[href], input, textarea, select, summary, [role=button], [role=menuitem], [role=menuitemradio], [role=menuitemcheckbox], [role=tab], [role=switch], [role=option], [contenteditable=true]"

/** Creates a made-up account with history and opens it in a browser. */
async function openWorld({ origin, seed = 1, phone = false, dark = false, start = "/chat", signedOut = false, cpu = 1, errors: onError } = {}) {
  let server
  if (!origin) { server = await startServer(); origin = server.origin }
  if (!/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) throw new Error("Only a local server may be tested.")
  const browser = await chromium.launch({ args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] })
  const context = await browser.newContext({ viewport: phone ? { width: 390, height: 780 } : { width: 1280, height: 800 }, hasTouch: phone, isMobile: phone, colorScheme: dark ? "dark" : "light", acceptDownloads: true, permissions: ["clipboard-read", "clipboard-write", "microphone", "camera", "notifications"] })
  context.setDefaultTimeout(10_000)
  await context.route("**/*", route => { const url = new URL(route.request().url()); return url.origin !== origin && /^https?:$/.test(url.protocol) ? route.abort("blockedbyclient") : route.continue() })
  const findings = [], history = []
  const report = (kind, detail, extra = {}) => { const finding = { kind, detail, after: history.slice(-6), ...extra }; findings.push(finding); onError?.(finding) }
  const watch = page => {
    page.on("pageerror", error => report("exception", error.stack?.slice(0, 600) || error.message))
    page.on("console", message => { if (message.type() === "error" && !/ERR_BLOCKED_BY_CLIENT|Failed to load resource/.test(message.text())) report("console-error", message.text().slice(0, 400)) })
    page.on("response", response => { if (response.status() >= 500 || response.status() === 404 && response.url().includes("/api/")) report("http", `${response.status()} ${new URL(response.url()).pathname}`) })
    page.on("dialog", dialog => void dialog.dismiss().catch(() => {}))
    page.on("filechooser", () => {})
  }
  if (!signedOut) {
    const bundle = (await esbuild.build({ stdin: { contents: ["messaging", "messaging-store", "identity", "profile-media", "profiles", "pq-peer"].map(name => `export * from "./lib/${name}"`).join("\n"), resolveDir: root }, bundle: true, write: false, platform: "browser", format: "iife", globalName: "Fixture", tsconfig: path.join(root, "tsconfig.json") })).outputFiles[0].text
    const setup = await context.newPage()
    await setup.route(`${origin}/__world`, route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>World</title>" }))
    await setup.goto(`${origin}/__world`); await setup.addScriptTag({ content: bundle })
    await setup.evaluate(async () => {
      const identity = async () => {
        const keys = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits", "deriveKey"])
        return { version: 2, publicKey: Array.from(new Uint8Array(await crypto.subtle.exportKey("raw", keys.publicKey)), n => n.toString(16).padStart(2, "0")).join(""), privateKey: { ...await crypto.subtle.exportKey("jwk", keys.privateKey), serotinePQ: Fixture.newPrivateSeed() } }
      }
      const own = await identity(), names = ["Mara", "Jonas", "Ines", "Theo", "妈妈", "Ravi", "A very long contact name that will never fit on one line"]
      const friends = await Promise.all(names.map(identity)), records = [], now = Date.now()
      const add = async (author, recipient, kind, payload, timestamp, id = crypto.randomUUID()) => {
        const event = await Fixture.signMessagingEvent({ version: 3, id, author: author.publicKey, conversationId: recipient.publicKey, recipients: [recipient.publicKey], kind, payload, timestamp }, author)
        records.push({ key: Fixture.eventStorageKey(event), event, local: author === own, delivered: author === own ? [recipient.publicKey] : [], receivedAt: timestamp })
        return id
      }
      const lines = ["ok", "See you at seven?", "https://example.com/a/very/long/path/that/keeps/going/and/going/without/any/break", "😀😀😀", "Here is `code` and **bold** and $x^2$", "你好，今天怎么样？", "x".repeat(900), Array.from({ length: 120 }, (_, n) => `Line ${n}`).join("\n")]
      const script = [[friends[0], 260], [friends[1], 30], [friends[2], 4], [friends[4], 12]]
      for (const [friend, count] of script) { let last
        for (let i = 0; i < count; i++) {
          const mine = i % 3 === 1, at = now - (count - i) * 47 * 60_000
          last = await add(mine ? own : friend, mine ? friend : own, "message", { content: i % 9 === 4 ? lines[(i / 9 | 0) % lines.length] : `Message ${i} about dinner plans`, ...(i % 17 === 5 && last ? { replyTo: last } : {}) }, at)
        }
        await add(friend, own, "poll", { question: "Which day?", options: ["Friday", "Saturday", "Sunday"] }, now - 20_000)
      }
      const database = await new Promise((resolve, reject) => {
        const request = indexedDB.open(`serotine-events:${own.publicKey}`, 1)
        request.onupgradeneeded = () => { request.result.createObjectStore("events", { keyPath: "key" }); request.result.createObjectStore("metadata") }
        request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error)
      })
      const tx = database.transaction(["events", "metadata"], "readwrite")
      for (const record of records) tx.objectStore("events").put(record)
      tx.objectStore("metadata").put(Fixture.defaultMessagingPreferences(), "preferences")
      await new Promise(resolve => { tx.oncomplete = resolve }); database.close()
      localStorage.setItem("serotine_identity_v2", JSON.stringify(own))
      Fixture.saveContacts(own.publicKey, friends.map((friend, i) => ({ pub: friend.publicKey, alias: names[i] })))
      // Two friends have opened the app before, so messages to them arrive.
      for (const friend of friends.slice(0, 2)) { const visitor = new Fixture.MessagingEngine(friend); await visitor.start(); await visitor.sync(); await new Promise(resolve => setTimeout(resolve, 400)); visitor.dispose() }
      window.engine = new Fixture.MessagingEngine(own)
      await engine.start()
      const group = await engine.createGroup("Weekend trip", [friends[0].publicKey, friends[1].publicKey]).catch(error => console.warn("group", error.message))
      if (group) await engine.sendText(group, "Who is driving?").catch(error => console.warn("group text", error.message))
      const community = await engine.communities.createCommunity({ name: "Film club", description: "We watch films.", admission: "direct" }).catch(error => console.warn("community", error.message))
      if (community) for (let i = 0; i < 25; i++) await engine.communities.sendMessage(community, engine.communities.model.communities.find(item => item.id === community).channels[0].id, `Film ${i}: worth seeing`).catch(error => console.warn("community text", error.message))
      engine.dispose()
    })
    await setup.close()
  }
  await context.addInitScript(() => {
    window.__slow = []
    try { new PerformanceObserver(list => { for (const e of list.getEntries()) if (e.interactionId) window.__slow.push({ at: e.startTime, type: e.name, ms: Math.round(e.duration), work: Math.round(e.processingEnd - e.processingStart), wait: Math.round(e.processingStart - e.startTime) }) }).observe({ type: "event", durationThreshold: 16, buffered: true }) } catch { /* Older browser. */ }
    window.__blocked = []
    try { new PerformanceObserver(list => window.__blocked.push(...list.getEntries().map(e => Math.round(e.duration)))).observe({ type: "longtask", buffered: true }) } catch { /* Older browser. */ }
  })
  const page = await context.newPage(); watch(page)
  if (cpu > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: cpu })
  context.on("page", extra => { if (extra !== page) { watch(extra); void pause(500).then(() => extra.close()).catch(() => {}) } })
  await page.goto(origin + (signedOut && start === "/chat" ? "/" : start)); await page.waitForTimeout(1500)

  const name = locator => locator.evaluate(node => `${node.getAttribute("role") || node.tagName.toLowerCase()} "${(node.getAttribute("aria-label") || node.innerText || node.getAttribute("placeholder") || node.title || node.name || node.id || "").trim().replace(/\s+/g, " ").slice(0, 60)}"`, null, { timeout: 1000 }).catch(() => "gone")
  /** Runs one action and returns how long the page took to show its result. */
  const timed = async (label, run) => {
    history.push(label)
    // A press that changes nothing is only finished by the next frame, so it must not count against this action.
    const began = await page.evaluate(() => { window.__slow = []; window.__blocked = []; return performance.now() }).catch(() => 0)
    let failed
    try { await run() } catch (error) { failed = error.message.split("\n")[0] }
    await page.waitForTimeout(140)
    const seen = await Promise.race([page.evaluate(from => ({ slow: performance.now() < from ? window.__slow : window.__slow.filter(event => event.at >= from), blocked: window.__blocked, wide: document.documentElement.scrollWidth - innerWidth, text: document.body.innerText.length, broken: /something went wrong|unexpected error/i.test(document.body.innerText) }), began).catch(() => null), pause(8000).then(() => "stuck")])
    if (seen === "stuck") { report("frozen", `The page did not answer for 8 s after: ${label}`); return { label, failed, ms: 8000 } }
    if (!seen) return { label, failed, ms: 0 }
    const worst = seen.slow.sort((a, b) => b.ms - a.ms)[0], ms = worst?.ms || 0
    if (ms > 100) report("slow", `${label}: ${ms} ms to show the result`, { ...worst, blocked: seen.blocked })
    else if (seen.blocked.some(value => value > 100)) report("blocked", `${label}: page busy for ${Math.max(...seen.blocked)} ms`, { blocked: seen.blocked })
    if (seen.wide > 2) report("overflow", `${label}: page is ${seen.wide}px too wide at ${page.viewportSize().width}px`)
    if (seen.text < 3 && page.url().startsWith("http")) report("blank", `${label}: nothing on screen`)
    if (seen.broken) report("error-screen", label)
    return { label, failed, ms, work: worst?.work, blocked: seen.blocked }
  }
  const act = async (kind, locator, value) => timed(`${kind} ${await name(locator)}${value === undefined ? "" : ` ← ${JSON.stringify(String(value).slice(0, 30))}`}`, () => kind === "fill" ? locator.fill(value, { timeout: 2000 }) : kind === "press" ? locator.press(value, { timeout: 2000 }) : locator[kind]({ timeout: 2000 }))
  return { origin, browser, context, page, findings, history, report, act, timed, name, random: random(seed), close: async () => { await browser.close(); server?.stop() } }
}

const JUNK = ["a", "asdfghjkl", "???", "😀👩‍👩‍👧‍👦🇨🇦", "<b>hi</b><script>alert(1)</script>", "مرحبا كيف حالك", "x".repeat(3000), "   ", "@", "@ma", "$$\\frac{", "```\ncode", "https://", "-1", "9".repeat(40), "\n\n\n", "'; DROP TABLE", "你好"]
const KEYS = ["Escape", "Enter", "Tab", "Shift+Tab", "ArrowDown", "ArrowUp", "ArrowRight", "ArrowLeft", "Space", "Backspace", "Delete", "Home", "End", "PageUp", "PageDown", "Control+a", "Control+z", "Control+k", "Control+f", "Shift+Enter", "Control+Enter"]
// click, mash, right-click, type, key, scroll, history, resize, drag, punch, poke, hold, swipe, zoom
const WEIGHTS = { any: [48, 8, 8, 10, 8, 10, 3, 3, 4, 3, 3, 3, 3, 2], masher: [50, 22, 10, 2, 4, 3, 1, 1, 2, 10, 12, 4, 2, 1], typist: [34, 2, 2, 38, 18, 2, 1, 1, 0, 12, 1, 1, 0, 0], scroller: [22, 2, 2, 3, 5, 60, 1, 2, 3, 1, 2, 2, 20, 4], navigator: [48, 3, 2, 3, 4, 4, 22, 8, 6, 1, 1, 1, 2, 3], puncher: [20, 20, 10, 5, 5, 5, 2, 2, 8, 30, 30, 10, 5, 3] }

/** Lets the careless person loose for a number of steps. */
async function wander(world, { steps = 150, persona = "any", focus, start = "/chat" } = {}) {
  const { page, random: next, timed, name, report, origin } = world
  const pick = list => list[Math.floor(next() * list.length)], weights = WEIGHTS[persona] || WEIGHTS.any
  const kinds = ["click", "mash", "context", "type", "key", "scroll", "history", "resize", "drag", "punch", "poke", "hold", "swipe", "zoom"], times = []
  const big = page.viewportSize(), used = new Map()
  for (let step = 0; step < steps; step++) {
    if (!page.url().startsWith(origin)) await page.goto(origin + start)
    if (focus && step % 12 === 0) { const target = page.getByRole("button", { name: focus }).first(); if (await target.isVisible().catch(() => false)) times.push(await world.act("click", target)) }
    let ticket = next() * weights.reduce((sum, weight) => sum + weight, 0), kind = kinds[0]
    for (let i = 0; i < kinds.length; i++) { if (ticket < weights[i]) { kind = kinds[i]; break } ticket -= weights[i] }
    // Only what a person could actually point at: on screen, enabled and not covered.
    const look = () => page.evaluate(selector => [...document.querySelectorAll(selector)].map((node, index) => {
      const box = node.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2
      if (!box.width || !box.height || x < 0 || y < 0 || x >= innerWidth || y >= innerHeight || node.disabled) return null
      const hit = document.elementFromPoint(x, y)
      if (!hit || !(node.contains(hit) || hit.contains(node) || hit.closest("label")?.contains(node))) return null
      return { index, x, y, small: Math.min(box.width, box.height) < 20, text: /^(input|textarea)$/i.test(node.tagName) && !/^(checkbox|radio|range|color|file|button|submit)$/.test(node.type) || node.isContentEditable, label: `${node.getAttribute("role") || node.tagName.toLowerCase()} "${(node.getAttribute("aria-label") || node.innerText || node.placeholder || node.title || node.id || "").trim().replace(/\s+/g, " ").slice(0, 50)}"` }
    }).filter(Boolean), CONTROLS).catch(() => [])
    let points = await look()
    // Something that is just closing covers the page for a moment; only a page that stays covered is a problem.
    if (!points.length) { await page.waitForTimeout(500); points = await look() }
    // A menu or dialog takes the page's pointer while it is open and must give it back.
    const locked = () => page.evaluate(() => getComputedStyle(document.body).pointerEvents === "none" && ![...document.querySelectorAll("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]")].some(node => node.getClientRects().length)).catch(() => false)
    if (await locked()) { await page.waitForTimeout(700); if (await locked()) { report("locked", "Nothing is open, yet the page takes no presses"); await page.goto(origin + start); continue } }
    if (!points.length) { const cover = await page.evaluate(() => document.elementFromPoint(innerWidth / 2, innerHeight / 2)?.outerHTML.slice(0, 160)).catch(() => ""); report("nothing-to-click", `No usable control at ${page.url().replace(origin, "").slice(0, 60)}`, { cover }); await timed("press Escape", () => page.keyboard.press("Escape")); if (step % 5 === 4) await page.goto(origin + start); continue }
    // Prefer what has been tried least, so every control gets its turn.
    points.sort((a, b) => (used.get(a.label) || 0) - (used.get(b.label) || 0))
    const target = next() < 0.7 ? points[Math.floor(next() * Math.min(points.length, 6))] : pick(points), fields = points.filter(point => point.text)
    if (["click", "mash", "context"].includes(kind)) used.set(target.label, (used.get(target.label) || 0) + 1)
    let run, label
    if (kind === "click") { label = `click ${target.label}`; run = () => page.mouse.click(target.x, target.y) }
    else if (kind === "mash") { const count = 2 + Math.floor(next() * 4); label = `click ×${count} ${target.label}`; run = () => page.mouse.click(target.x, target.y, { clickCount: count, delay: 5 }) }
    else if (kind === "context") { label = `right-click ${target.label}`; run = () => page.mouse.click(target.x, target.y, { button: "right" }) }
    else if (kind === "type") { const field = fields.length ? pick(fields) : target, text = pick(JUNK); label = `type ${JSON.stringify(text.slice(0, 16))} in ${field.label}`; run = async () => { await page.mouse.click(field.x, field.y); await page.keyboard.insertText(text); if (next() < 0.4) await page.keyboard.press("Enter") } }
    else if (kind === "key") { const key = pick(KEYS), count = 1 + Math.floor(next() * 3); label = `press ${key} ×${count}`; run = async () => { for (let i = 0; i < count; i++) await page.keyboard.press(key) } }
    else if (kind === "scroll") { const dy = (next() < 0.5 ? -1 : 1) * (40 + Math.floor(next() * 900)), x = Math.floor(next() * big.width), y = Math.floor(next() * big.height); label = `scroll ${dy} ×8 at ${x},${y}`; run = async () => { await page.mouse.move(x, y); for (let i = 0; i < 8; i++) { await page.mouse.wheel(0, dy); await page.waitForTimeout(12) } } }
    else if (kind === "history") { const how = pick(["goBack", "goForward", "reload"]); label = how; run = async () => { await page[how]({ timeout: 8000 }); await page.waitForTimeout(500) } }
    else if (kind === "resize") { const width = pick([320, 390, 700, 900, 1280, 1800]), height = pick([500, 700, 1000]); label = `resize ${width}×${height}`; run = () => page.setViewportSize({ width, height }) }
    else if (kind === "punch") { const keys = Array.from({ length: 6 + Math.floor(next() * 10) }, () => pick([..."asdfjkl;ghqweruiop ", "Enter", "Tab", "Escape", "ArrowDown", "Shift", "Backspace"])); label = `punch the keyboard (${keys.join(" ")})`; run = async () => { for (const key of keys) await page.keyboard.down(key); for (const key of keys) await page.keyboard.up(key) } }
    else if (kind === "poke") { const spots = Array.from({ length: 8 }, () => [Math.floor(next() * big.width), Math.floor(next() * big.height)]); label = `poke at ${spots.map(spot => spot.join(",")).join(" ")}`; run = async () => { for (const [x, y] of spots) await page.mouse.click(x, y, { button: next() < 0.2 ? "right" : "left" }) } }
    else if (kind === "hold") { label = `hold ${target.label} for 700 ms`; run = async () => { await page.mouse.move(target.x, target.y); await page.mouse.down(); await page.waitForTimeout(700); await page.mouse.up() } }
    else if (kind === "swipe") { const x = Math.floor(next() * big.width), y = Math.floor(next() * big.height), dx = pick([-300, 0, 300]), dy = dx ? 0 : pick([-400, 400]); label = `swipe ${dx},${dy} from ${x},${y}`; run = async () => { const touch = await page.context().newCDPSession(page); await touch.send("Input.synthesizeScrollGesture", { x, y, xDistance: dx, yDistance: dy, speed: 3000, gestureSourceType: "touch" }).catch(() => {}); await touch.detach() } }
    else if (kind === "zoom") { const dy = pick([-300, 300]); label = `zoom ${dy}`; run = async () => { await page.keyboard.down("Control"); await page.mouse.wheel(0, dy); await page.keyboard.up("Control") } }
    else { const to = pick(points); label = `drag ${target.label} to ${to.label}`; run = async () => { await page.mouse.move(target.x, target.y); await page.mouse.down(); await page.mouse.move(to.x, to.y, { steps: 5 }); await page.mouse.up() } }
    const before = kind === "click" ? await page.evaluate(() => document.documentElement.outerHTML.length + location.href).catch(() => "") : ""
    const result = await timed(label, run); times.push(result)
    if (kind === "click" && before && !target.text && result.ms === 0 && await page.evaluate(() => document.documentElement.outerHTML.length + location.href).catch(() => "x") === before) report("no-visible-change", label)
  }
  void name
  return times
}

module.exports = { openWorld, wander, startServer, CONTROLS, JUNK, KEYS }

if (require.main === module) void (async () => {
  const args = process.argv.slice(2), flag = (key, fallback) => { const at = args.indexOf(`--${key}`); return at < 0 ? fallback : args[at + 1]?.startsWith("--") || args[at + 1] === undefined ? true : args[at + 1] }
  if (flag("serve")) { const server = await startServer(flag("data", undefined), Number(flag("serve"))); console.log(`Serving ${server.origin}`); return }
  const options = { origin: flag("origin"), seed: Number(flag("seed", 1)), steps: Number(flag("steps", 150)), start: flag("start", "/chat"), persona: flag("persona", "any"), focus: flag("focus"), phone: !!flag("phone"), dark: !!flag("dark"), cpu: Number(flag("cpu", 1)), signedOut: !!flag("signed-out") }
  const world = await openWorld(options)
  try {
    const times = (await wander(world, options)).map(item => item.ms).sort((a, b) => a - b), groups = new Map()
    for (const finding of world.findings) { const key = `${finding.kind}: ${finding.detail}`; if (!groups.has(key)) groups.set(key, { ...finding, count: 0 }); groups.get(key).count++ }
    for (const { kind, detail, count, after, work, wait, blocked } of groups.values()) console.log(`\n[${kind}]${count > 1 ? ` ×${count}` : ""} ${detail}${work === undefined ? "" : ` (work ${work}, waiting ${wait}, busy ${blocked})`}\n   after: ${after.slice(0, -1).join(" → ")}`)
    console.log(`\nseed ${options.seed}: ${times.length} actions, median ${times[times.length >> 1]} ms, 95th ${times[Math.floor(times.length * .95)]} ms, slowest ${times.at(-1)} ms, ${groups.size} kinds of finding`)
    const serious = [...groups.values()].filter(item => ["exception", "frozen", "blank", "error-screen", "http", "locked"].includes(item.kind))
    if (serious.length) process.exitCode = 1
  } finally { await world.close() }
})().catch(error => { console.error(error); process.exitCode = 1 })
