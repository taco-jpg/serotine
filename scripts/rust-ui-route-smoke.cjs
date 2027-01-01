#!/usr/bin/env node
/* eslint-disable no-console */
/** Actual static app, isolated loopback Rust relay, fresh synthetic identity.
 * Run alongside the existing, much broader rust-browser-smoke suite. */
const assert = require('node:assert/strict')
const { chromium } = require('playwright')
const { chooseFromStart } = require('./inbox-smoke-support.cjs')

async function main() {
  const value = process.env.SEROTINE_TEST_URL
  assert.ok(value, 'Start an isolated local Rust relay using a fresh database and asset directory.')
  const url = new URL(value)
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
  assert.equal(url.username + url.password + url.search + url.hash, '')
  assert.equal(url.pathname, '/')
  const origin = url.origin
  const options = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] }
  if (process.env.SEROTINE_CHROMIUM_PATH) options.executablePath = process.env.SEROTINE_CHROMIUM_PATH
  const browser = await chromium.launch(options)
  try {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: 'dark' })
    const errors = []
    await context.route('**/*', route => {
      const target = new URL(route.request().url())
      return /^https?:$/.test(target.protocol) && target.origin !== origin
        ? route.abort('blockedbyclient') : route.continue()
    })
    const page = await context.newPage()
    page.on('pageerror', error => errors.push(error.message))
    const engine = async (p, expected = 'rust-wasm') => {
      await p.waitForFunction(name => document.documentElement.dataset.serotineRouteEngine === name, expected)
      assert.equal(await p.evaluate(() => document.documentElement.dataset.serotineClientEngine),
        expected === 'rust-wasm' ? 'rust-wasm' : 'webcrypto')
    }
    const landing = () => page.getByRole('heading', { name: /The server only gets the shadow\./, level: 1 })
    await page.goto(origin)
    await landing().waitFor()
    await engine(page)
    await page.evaluate(() => { window.__routeSmokeDocument = true })
    await page.getByRole('link', { name: 'Try it', exact: true }).focus()
    await page.keyboard.press('Enter')
    await page.waitForURL(origin + '/#try')
    await page.getByRole('link', { name: 'Create your identity', exact: true }).first().click()
    await page.waitForURL(origin + '/login')
    await page.getByRole('heading', { name: 'Join Serotine', exact: true }).waitFor()
    await engine(page)
    assert.equal(await page.evaluate(() => window.__routeSmokeDocument), true)
    await page.getByRole('button', { name: 'Create my identity', exact: true }).click()
    await page.waitForURL(origin + '/chat')
    await page.locator('[title="Inbox connected"]').waitFor()
    await engine(page)
    await page.locator('main .welcome[data-serotine-view="rust"]').waitFor()
    await page.locator('main').getByRole('button', { name: 'Invite a friend', exact: true }).click()
    const invite = await page.getByLabel('Your invite link', { exact: true }).inputValue()
    const address = new URLSearchParams(new URL(invite).hash.slice(1)).get('invite')
    assert.match(address, /^04[0-9a-f]{128}$/)
    await page.keyboard.press('Escape')
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    await chooseFromStart(page, 'Message yourself')
    await page.waitForURL(origin + '/chat/' + address)
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
    await engine(page)
    const draft = 'Synthetic navigation draft'
    await page.getByRole('textbox', { name: 'Message', exact: true }).fill(draft)
    await chooseFromStart(page, 'Create or join a community')
    await page.waitForURL(origin + '/chat/communities')
    await page.getByRole('heading', { name: 'Communities', exact: true }).waitFor()
    await engine(page)
    await page.goBack()
    await page.waitForURL(origin + '/chat/' + address)
    await page.waitForFunction(value => document.querySelector('[aria-label="Message"]')?.value === value, draft)
    await page.goForward()
    await page.waitForURL(origin + '/chat/communities')
    await page.goBack()
    await page.waitForURL(origin + '/chat/' + address)
    assert.equal(await page.evaluate(() => window.__routeSmokeDocument), true)
    await page.setViewportSize({ width: 390, height: 844 })
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
    await page.reload()
    await engine(page)
    await page.getByRole('textbox', { name: 'Message', exact: true }).waitFor()
    await page.goto(origin + '/chat/not-a-valid-address')
    await page.getByRole('heading', { name: 'This address isn’t here.', exact: true }).waitFor()
    await engine(page)
    assert.deepEqual(errors, [])
    console.log('PASS actual Rust route dispatch, keyboard link, synthetic identity, draft, Back/Forward, mobile, reload, 404')

    // A browser-enforced restrictive CSP must not strand users. Apply only to
    // this isolated test response; no server or production policy is changed.
    const fallback = await browser.newContext()
    await fallback.route('**/*', async route => {
      const target = new URL(route.request().url())
      if (/^https?:$/.test(target.protocol) && target.origin !== origin) return route.abort('blockedbyclient')
      if (route.request().resourceType() !== 'document') return route.continue()
      const response = await route.fetch()
      return route.fulfill({ response, headers: { ...response.headers(),
        'content-security-policy': "script-src 'self' 'unsafe-inline'" } })
    })
    const fallbackPage = await fallback.newPage()
    await fallbackPage.goto(origin)
    await fallbackPage.getByRole('heading', { name: /The server only gets the shadow\./, level: 1 }).waitFor()
    await engine(fallbackPage, 'typescript')
    await fallbackPage.getByRole('link', { name: 'Create your identity', exact: true }).first().click()
    await fallbackPage.getByRole('heading', { name: 'Join Serotine', exact: true }).waitFor()
    await engine(fallbackPage, 'typescript')
    console.log('PASS actual browser CSP denial retains TypeScript routing')
  } finally { await browser.close() }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
