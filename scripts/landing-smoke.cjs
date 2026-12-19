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
    const input = page.getByRole("textbox", { name: "You write", exact: true })
    await input.fill("meet me at the bridge")
    await page.waitForFunction(previous => document.querySelector("[data-seal-output]").textContent !== previous, before)
    const after = await output.textContent()
    assert.match(after, /^[0-9a-f]{1,4}( [0-9a-f]{1,4})*$/)
    assert.ok(!after.includes("bridge"), "the relay view never shows the typed text")
    assert.equal(await page.locator("[data-seal-recipient]").textContent(), "meet me at the bridge", "the recipient preview mirrors the input")
    await input.fill("x".repeat(400))
    assert.equal((await input.inputValue()).length, 280, "the note is capped")
    await noOverflow(page, "long note")
    await page.setViewportSize({ width: 320, height: 740 })
    await noOverflow(page, "long note on a phone")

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
    assert.match(await noScript.page.locator("[data-seal-output]").textContent(), /^[0-9a-f]{4} /, "without JavaScript the relay view still renders")
    await noScript.context.close()

    assert.deepEqual(errors, [])
    console.log(`PASS landing: ${viewports.length * 2} viewports, seal demo, theme toggle and no-JavaScript render`)
  } finally {
    await browser.close()
  }
}

main().catch(error => { console.error(error); process.exitCode = 1 })
