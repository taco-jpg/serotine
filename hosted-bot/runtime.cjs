/* eslint-disable no-console */
const path = require('node:path')
const fs = require('node:fs')
const { chromium } = require('playwright')
const esbuild = require('esbuild')
const root = path.resolve(__dirname, '..')
const addressPattern = /^04[0-9a-f]{128}$/
function trustedOrigin(value, local = false) {
  const url = new URL(value)
  if (url.origin !== value || (url.protocol !== 'https:' && !(local && url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))) throw Error('Invalid relay origin.')
  return url.origin
}
async function bundle() {
  const engine = path.join(root, 'client-core/pkg/web/engine.mjs')
  if (!fs.existsSync(engine)) throw Error('Build the Rust client before starting the hosted endpoint.')
  const result = await esbuild.build({ stdin: { contents: 'export * from "./hosted-bot/client"; export { MessagingEngine } from "./lib/messaging"; export { createIdentity, loadIdentity, saveContacts } from "./lib/identity";', resolveDir: root },
    inject: [engine], loader: { '.wasm': 'binary' }, bundle: true, write: false, platform: 'browser', format: 'iife', globalName: 'SerotineManaged', target: 'es2022', tsconfig: path.join(root, 'tsconfig.json'),
    // wasm-bindgen also emits an unused async loader. Its relative URL must
    // never point at the relay. The injected entry initializes embedded bytes.
    define: { 'process.env.NODE_ENV': '"production"', 'import.meta.url': '"about:blank"' } })
  return result.outputFiles[0].text
}
async function isolatedPage(context, origin, source) {
  const runtimeURL = origin + '/__serotine_managed_endpoint'
  const api = new Set(['/api/relay', '/api/groups', '/api/retention'])
  // Never load executable code, media, links, or arbitrary pages from the
  // relay. Use only the reviewed local build and existing signed client APIs.
  await context.route('**/*', route => {
    const request = route.request(), url = new URL(request.url())
    if (url.href === runtimeURL && request.method() === 'GET') return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Managed Serotine endpoint</title>' })
    if (url.origin === origin && api.has(url.pathname) && !url.search && request.method() === 'POST') return route.continue()
    return route.abort('blockedbyclient')
  })
  await context.routeWebSocket('**/*', socket => socket.close())
  const page = context.pages()[0] || await context.newPage()
  for (const extra of context.pages()) if (extra !== page) await extra.close()
  await page.goto(runtimeURL)
  await page.addScriptTag({ content: source })
  return page
}
function pageController(page) {
  let tail = Promise.resolve()
  const serialize = fn => {
    const job = tail.then(fn)
    tail = job.catch(() => {})
    return job
  }
  return {
    tick: () => serialize(() => page.evaluate(() => window.managedBot.tick())),
    call: (name, args, authorize = async () => true) => serialize(async () => {
      if (!await authorize()) throw Error('Authorization no longer active.')
      return page.evaluate(({ name, args }) => window.managedBot.call(name, args), { name, args })
    }),
    close: () => serialize(() => page.evaluate(() => window.managedBot?.stop()).catch(() => {})),
  }
}
function requirePrivateDirectory(dir) {
  if (!path.isAbsolute(dir) || path.resolve(dir) === root || path.resolve(dir).startsWith(root + path.sep)) throw Error('Use a dedicated absolute profile directory outside the repository.')
  const stat = fs.lstatSync(dir)
  if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw Error('Profile directory must be owner-only.')
}
async function launch({ origin, dir, bot, owner, provision = false }) {
  if (process.platform !== 'linux' || process.getuid() === 0) throw Error('Use a dedicated non-root Linux service account.')
  trustedOrigin(origin)
  if (!addressPattern.test(owner) || (!provision && (!addressPattern.test(bot) || bot === owner))) throw Error('Independent identity configuration required.')
  requirePrivateDirectory(dir)
  process.umask(0o077)
  const lock = path.join(dir, 'service.lock')
  const fd = fs.openSync(lock, 'wx', 0o600)
  let context
  try {
    fs.writeFileSync(fd, String(process.pid))
    context = await chromium.launchPersistentContext(path.join(dir, 'profile'), { headless: true, chromiumSandbox: true, serviceWorkers: 'block', acceptDownloads: false })
    const page = await isolatedPage(context, origin, await bundle())
    if (provision) {
      const value = await page.evaluate(owner => window.SerotineManaged.provision(owner), owner)
      await context.close()
      fs.closeSync(fd); fs.rmSync(lock)
      return { provisioned: value }
    }
    await page.evaluate(async ({ bot, owner }) => { window.managedBot = await window.SerotineManaged.open(bot, owner) }, { bot, owner })
    const controller = pageController(page)
    return { ...controller, close: async () => {
      try { await controller.close(); await context.close() } finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }) }
    } }
  } catch (error) {
    await context?.close().catch(() => {})
    fs.closeSync(fd); fs.rmSync(lock, { force: true })
    throw error
  }
}
module.exports = { bundle, isolatedPage, pageController, launch, trustedOrigin }
