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
  const browser = await chromium.launch({ executablePath: process.env.SEROTINE_CHROMIUM_PATH || undefined })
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
    for (const theme of ["light", "dark"]) for (const [width, height] of viewports) {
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
    }

    const { context, page } = await open({ viewport: { width: 1280, height: 800 }, colorScheme: "light" })
    const output = page.locator("[data-seal-output]")
    const before = await output.textContent()
    const input = page.getByRole("textbox", { name: "Your message to Mara", exact: true })
    await input.fill("meet me at the bridge")
    await page.waitForFunction(previous => document.querySelector("[data-seal-output]").textContent !== previous, before)
    const after = await output.textContent()
    assert.match(after, /^[0-9a-f]{2}( [0-9a-f]{2})+$/)
    assert.ok(!after.includes("bridge"), "the shadow never shows the typed text")
    // The shadow lies on the floor and follows the light.
    const shadow = () => page.locator("[data-seal-output]").evaluate(node => node.style.transform)
    await page.mouse.move(200, 120); await page.waitForTimeout(700)
    const left = await shadow()
    await page.mouse.move(1100, 120); await page.waitForTimeout(700)
    assert.match(left, /^matrix3d/); assert.notEqual(left, await shadow(), "moving the light moves the shadow")
    await input.press("Enter")
    await page.locator("[data-seal-recipient]").waitFor()
    // The same message, byte by byte: one changed byte and it no longer opens.
    const bytes = page.getByRole("group", { name: "The bytes of your message" }).getByRole("button")
    assert.equal(await bytes.count(), 12 + "meet me at the bridge".length + 16)
    const message = page.locator("[data-tamper-message]")
    await page.waitForFunction(() => document.querySelector("[data-tamper-message]").textContent === "meet me at the bridge")
    await bytes.nth(20).click(); await page.locator("[data-tamper][data-refused]").waitFor()
    assert.equal(await message.getAttribute("data-fallen"), "true")
    await bytes.nth(20).click(); await page.locator("[data-tamper]:not([data-refused])").waitFor()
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

    const noScript = await open({ viewport: { width: 390, height: 844 } }, false)
    assert.match(await noScript.page.locator("[data-seal-output]").textContent(), /^[0-9a-f]{2} /, "without JavaScript the shadow's bytes still render")
    await noScript.context.close()

    const calm = await open({ viewport: { width: 1280, height: 800 }, reducedMotion: "reduce" })
    await calm.page.waitForTimeout(900)
    assert.equal(await calm.page.locator("[data-seal-input]").inputValue(), "Surprise party, Saturday. Not a word to Dad.", "nothing types itself when motion is reduced")
    const still = () => calm.page.locator("[data-seal-output]").evaluate(node => node.style.transform)
    const first = await still(); await calm.page.waitForTimeout(500)
    assert.equal(first, await still(), "the light stands still when motion is reduced")
    await calm.context.close()

    assert.deepEqual(errors, [])
    console.log(`PASS landing: ${viewports.length * 2} viewports, light and shadow, changed bytes, the working app, palettes, an address, theme toggle, reduced motion and no-JavaScript render`)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
