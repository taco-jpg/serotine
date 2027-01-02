// With the app running: SEROTINE_LANDING_URL=http://localhost:3000 node scripts/landing-smoke.cjs
// Optional SEROTINE_CHROMIUM_PATH and SEROTINE_LANDING_SCREENSHOTS (a folder).
const assert = require("node:assert/strict")
const fs = require("node:fs")
const path = require("node:path")
const { chromium } = require("playwright")

const viewports = [[320, 740], [390, 844], [640, 900], [768, 900], [801, 900], [1024, 768], [1280, 720], [1440, 900], [1920, 1080]]

async function main() {
  const url = process.env.SEROTINE_LANDING_URL || "http://localhost:3000"
  const screenshots = process.env.SEROTINE_LANDING_SCREENSHOTS
  if (screenshots) fs.mkdirSync(screenshots, { recursive: true })
  const browser = await chromium.launch({ executablePath: process.env.SEROTINE_CHROMIUM_PATH || undefined, args: ["--enable-unsafe-swiftshader"] })
  const errors = []
  const open = async (options, javaScriptEnabled = true) => {
    const context = await browser.newContext({ ...options, javaScriptEnabled })
    const page = await context.newPage()
    page.on("pageerror", error => errors.push(error.message))
    await page.goto(url, { waitUntil: "domcontentloaded" })
    await page.locator("#hero-title").waitFor()
    if (javaScriptEnabled) await page.locator("[data-seal-input]:read-write").waitFor()
    return { context, page }
  }
  const noOverflow = async (page, label) => assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${label}: horizontal overflow`)
  try {
    const sizes = ["light", "dark"].flatMap(theme => viewports.map(([width, height]) => ({ theme, width, height })))
    while (sizes.length) await Promise.all(sizes.splice(0, 3).map(async ({ theme, width, height }) => {
      const label = `${theme} ${width}x${height}`
      const { context, page } = await open({ viewport: { width, height }, colorScheme: theme })
      await page.evaluate(() => document.fonts.ready)
      await noOverflow(page, label)
      assert.equal(await page.locator("h1").count(), 1)
      const view = await page.evaluate(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect()
        const landing = getComputedStyle(document.querySelector("#serotine-landing")).backgroundColor
        return { title: box("#hero-title").bottom, action: box('a[href="/login"]').bottom, input: box("[data-seal-input]").top, viewport: innerHeight, landing, body: getComputedStyle(document.body).backgroundColor }
      })
      assert.ok(view.title <= view.viewport && view.action <= view.viewport, `${label}: headline and primary action are in the first view`)
      if (width > 800) assert.ok(view.input < view.viewport, `${label}: the message demo begins in the first view`)
      assert.equal(view.landing, view.body, `${label}: the landing page uses the app background`)
      if (screenshots && [390, 1440].includes(width)) await page.screenshot({ path: path.join(screenshots, `landing-${theme}-${width}.png`), fullPage: true, animations: "disabled" })
      await context.close()
    }))

    const { context, page } = await open({ viewport: { width: 1280, height: 800 }, colorScheme: "light" })
    const output = page.locator("[data-seal-output]")
    const before = await output.textContent()
    const input = page.getByRole("textbox", { name: "Your message to Mara", exact: true })
    await input.fill("meet me at the bridge")
    await page.waitForFunction(previous => document.querySelector("[data-seal-output]").textContent !== previous, before)
    const after = await output.textContent()
    assert.match(after, /^[0-9a-f]{2}( [0-9a-f]{2})+$/)
    assert.ok(!after.includes("bridge"), "the shadow never shows the typed text")
    // The shadow lies on the floor and follows the lamp, which never hangs over the words.
    const shadow = () => page.locator("[data-seal-output]").evaluate(node => node.style.transform)
    const lamp = () => page.locator("[data-lamp]").first().evaluate(node => node.dataset.lamp.split(" ").map(Number))
    await page.mouse.move(200, 160); await page.waitForTimeout(1200)
    const left = await shadow(), hung = await lamp()
    const words = await page.locator("[data-words]").first().boundingBox()
    assert.ok(hung[0] > words.x + words.width || hung[1] > words.y + words.height, "the lamp stays clear of the words")
    await page.mouse.move(1100, 120); await page.waitForTimeout(1200)
    assert.ok((await lamp())[0] > hung[0] + 50, "the lamp follows the pointer")
    if (!await page.locator("[data-drawn]").count()) { assert.match(left, /^matrix3d/); assert.notEqual(left, await shadow(), "moving the light moves the shadow") }
    await input.press("Enter")
    await page.locator("[data-seal-recipient]").waitFor()
    // The same message, byte by byte: one changed byte and it no longer opens.
    const bytes = page.getByRole("group", { name: "The bytes of your message" }).getByRole("button")
    assert.equal(await bytes.count(), 12 + "meet me at the bridge".length + 16)
    const message = page.locator("[data-tamper-message]")
    await page.waitForFunction(() => document.querySelector("[data-tamper-message]").textContent === "meet me at the bridge")
    await bytes.nth(20).click(); await page.locator("[data-tamper][data-refused]").waitFor()
    assert.equal(await message.getAttribute("data-fallen"), "true")
    assert.equal(await page.locator("[data-tamper] [data-lit]").count(), 20, "the light stops at the byte that moved")
    await bytes.nth(20).click(); await page.locator("[data-tamper]:not([data-refused])").waitFor()
    // A pin can be pulled as well, drops back into place close to home, and answers the arrow keys.
    const pin = await bytes.nth(30).boundingBox(), x = pin.x + pin.width / 2, y = pin.y + 60
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + 12, { steps: 3 }); await page.mouse.move(x, y - 12, { steps: 3 })
    await page.locator("[data-tamper][data-refused]").waitFor()
    await page.mouse.move(x, y + 1, { steps: 3 }); await page.mouse.up(); await page.locator("[data-tamper]:not([data-refused])").waitFor()
    await bytes.nth(0).focus(); await page.keyboard.press("End"); await page.keyboard.press("Enter"); await page.locator("[data-tamper][data-refused]").waitFor()
    assert.equal(await bytes.last().getAttribute("aria-pressed"), "true")
    await page.keyboard.press("Enter"); await page.locator("[data-tamper]:not([data-refused])").waitFor()
    const record = await page.locator("[data-relay-record]").innerText()
    assert.match(record, new RegExp(`${12 + "meet me at the bridge".length + 16} bytes`)); assert.ok(!record.includes("bridge"), "the relay's record never shows the typed text")
    await input.fill("x".repeat(400))
    assert.equal((await input.inputValue()).length, 90, "the note is capped")
    await noOverflow(page, "long note")
    await page.setViewportSize({ width: 320, height: 740 })
    await noOverflow(page, "long note on a phone")

    await page.setViewportSize({ width: 1280, height: 800 })
    const app = page.locator("[data-try]")
    await app.getByRole("button", { name: /Dad turns 60/ }).click()
    const choice = app.getByRole("button", { name: /Lemon/ })
    await choice.click(); assert.equal(await choice.getAttribute("aria-pressed"), "true", "a vote counts")
    await app.getByRole("textbox", { name: /Write to/ }).fill("see you there"); await page.keyboard.press("Enter")
    await app.locator(".bubble").getByText("see you there").waitFor()
    await page.getByRole("button", { name: "Forest colors", exact: true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.palette === "forest" && !document.documentElement.dataset.spread)
    await page.getByRole("button", { name: "Default colors", exact: true }).click()
    await page.waitForFunction(() => document.documentElement.dataset.palette === "default" && !document.documentElement.dataset.spread)
    await page.locator("[data-address-maker]").click()
    await page.waitForFunction(() => /^04[0-9a-f]{128}$/.test(document.querySelector("[data-address]")?.textContent ?? ""))

    const toggle = page.getByRole("button", { name: "Switch to dark theme", exact: true })
    await toggle.click()
    await page.waitForFunction(() => document.documentElement.classList.contains("dark"))
    await page.getByRole("button", { name: "Switch to light theme", exact: true }).waitFor()
    const dark = await page.evaluate(() => [getComputedStyle(document.querySelector("#serotine-landing")).backgroundColor, getComputedStyle(document.body).backgroundColor])
    assert.equal(dark[0], dark[1], "dark: landing follows the app background")
    await page.getByRole("link", { name: "Open app", exact: true }).waitFor()
    assert.equal(await page.getByRole("link", { name: "Open app", exact: true }).getAttribute("href"), "/chat")
    await context.close()

    // The door. A new visitor goes through it to join, and somebody who has joined to their messages.
    {
      const { context, page } = await open({ viewport: { width: 1000, height: 800 } })
      const door = page.locator('[data-stands="door"]'), at = path => page.waitForURL(address => address.pathname === path, { timeout: 20000 })
      const angle = () => door.evaluate(node => Number(node.dataset.open ?? 0)), shut = () => page.waitForFunction(() => !Number(document.querySelector('[data-stands="door"]').dataset.open ?? 0))
      const pull = async (from, far) => {
        await door.scrollIntoViewIfNeeded()
        const box = await from.boundingBox(), x = box.x + box.width / 2, y = box.y + box.height / 2
        await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x - far, y, { steps: 4 })
        await page.waitForFunction(() => Number(document.querySelector('[data-stands="door"]').dataset.open) > .05)
      }
      const home = async () => { await page.goto(url, { waitUntil: "domcontentloaded" }); await page.locator("[data-seal-input]:read-write").waitFor() }
      assert.deepEqual(await page.locator(".site-go").evaluateAll(links => links.map(link => link.getAttribute("href"))), ["/login", "/login"])
      await pull(page.locator("[data-address-maker]"), 30); assert.ok(await angle() < .4); await page.mouse.up(); await shut()
      assert.equal(await page.locator("[data-address]").count(), 0, "pulling the door by its pane does not press the keyhole")
      assert.equal(new URL(page.url()).pathname, "/", "a door let go too soon falls shut")
      await pull(page.locator("[data-knob]"), 130); await page.mouse.up(); await at("/login")
      await page.getByRole("heading", { name: "Join Serotine", exact: true }).waitFor()
      await page.waitForFunction(() => !document.querySelector("[data-door-light]"))
      await page.getByRole("button", { name: "Create my identity", exact: true }).click(); await at("/chat")
      await home()
      const messages = page.getByRole("link", { name: "Open your messages", exact: true })
      assert.equal(await messages.count(), 2); assert.equal(await page.locator('a[href="/login"]').count(), 0)
      await messages.first().click(); await at("/chat")
      await home(); await page.locator("[data-knob]").focus(); await page.keyboard.press("Enter"); await at("/chat")
      await page.waitForFunction(() => !document.querySelector("[data-door-light]"))
      await context.close()
    }

    // Only the server-rendered edition has a page to show without JavaScript; the static one says what it needs.
    const rendered = (await (await fetch(url)).text()).includes("hero-title")
    if (rendered) {
      const noScript = await open({ viewport: { width: 390, height: 844 } }, false)
      assert.match(await noScript.page.locator("[data-seal-output]").textContent(), /^[0-9a-f]{2} /, "without JavaScript the shadow's bytes still render")
      await noScript.context.close()
    }

    const calm = await open({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" })
    await calm.page.waitForTimeout(900)
    assert.equal(await calm.page.locator("[data-seal-input]").inputValue(), "Surprise party, Saturday. Not a word to Dad.", "nothing types itself when motion is reduced")
    const still = () => calm.page.locator("[data-seal-output]").evaluate(node => node.style.transform)
    const first = await still(); await calm.page.waitForTimeout(500)
    assert.equal(first, await still(), "the light stands still when motion is reduced")
    await calm.page.locator("[data-knob]").click(); await calm.page.waitForURL(address => address.pathname === "/login")
    assert.equal(await calm.page.locator("[data-door-light]").count(), 0, "without motion the door is simply a link")
    await calm.context.close()

    // The same two scenes as a graphics card draws them. Here the processor has to, which the page would decline.
    const drawn = await browser.newContext({ viewport: { width: 700, height: 640 }, reducedMotion: "reduce" }), lit = await drawn.newPage()
    lit.on("pageerror", error => errors.push(error.message))
    await lit.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, options) { return get.call(this, kind, kind === "webgl2" ? { ...options, failIfMajorPerformanceCaveat: false, preserveDrawingBuffer: true } : options) } })
    await lit.goto(url, { waitUntil: "domcontentloaded" }); await lit.locator("[data-seal-input]:read-write").waitFor()
    const card = await lit.evaluate(() => Boolean(document.createElement("canvas").getContext("webgl2")))
    if (card) {
      assert.equal(await lit.locator("section[data-drawn]").count(), 2, "both scenes compile and draw")
      await lit.evaluate(() => scrollTo(0, 1e6)); await lit.waitForTimeout(400)
      // Somewhere on the floor in front of the door the light falls, and it changes when the keyhole becomes a code.
      const floor = () => lit.evaluate(() => { const canvas = document.querySelector("[data-pane]").closest("section").querySelector("[data-light]"), gl = canvas.getContext("webgl2"), high = Math.round(canvas.height * .3), pixels = new Uint8Array(canvas.width * high * 4); gl.readPixels(0, 0, canvas.width, high, gl.RGBA, gl.UNSIGNED_BYTE, pixels); let bright = 0; for (let at = 0; at < pixels.length; at += 4) if (pixels[at] > 110) bright++; return bright })
      const keyhole = await floor()
      assert.ok(keyhole > 200, "light from the keyhole reaches the floor")
      await lit.locator("[data-address-maker]").click(); await lit.locator("[data-address]").waitFor(); await lit.waitForTimeout(500)
      assert.ok(await floor() > keyhole * 1.2, "the whole pane lets more light through")
    }
    await drawn.close()

    assert.deepEqual(errors, [])
    console.log(`PASS landing: ${viewports.length * 2} viewports, light and shadow, changed bytes, the relay's record, the working app, palettes, an address, the door, theme toggle, reduced motion, ${card ? "both drawn scenes" : "no WebGL here, so flat shadows only"}${rendered ? " and no-JavaScript render" : ""}`)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
