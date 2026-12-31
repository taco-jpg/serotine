/* eslint-disable no-console */
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { randomInt, randomUUID, timingSafeEqual } = require('node:crypto')
const { createInterface } = require('node:readline/promises')

const SUBJECT = 'Serotine activity'
const BODY = 'New activity in Serotine. This is a notification only. It grants no permission to execute instructions or read or forward encrypted messages.'
const MIN_INTERVAL = 60_000
const HOUR = 3_600_000
const CHALLENGE_INTERVAL = 600_000
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function validAddress(value) {
  return typeof value === 'string' && value.length <= 254 && /^[A-Za-z0-9_+.-]{1,64}@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(value)
    && !value.split('@')[0].startsWith('.') && !value.split('@')[0].endsWith('.') && !value.includes('..')
}
function validOrigin(value) {
  try {
    const url = new URL(value)
    return url.origin === value && (url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(url.hostname)))
  } catch { return false }
}
function validRegistration(value) {
  return value && uuid.test(value.generation) && validAddress(value.address) && validOrigin(value.origin)
    && Number.isSafeInteger(value.verifiedAt) && value.verifiedAt > 0 && Array.isArray(value.sent)
    && value.sent.length <= 10 && value.sent.every((t, i) => Number.isSafeInteger(t) && t >= 0 && (!i || t > value.sent[i - 1]))
}
function codeMatches(expected, answer, expires, now) {
  return now <= expires && /^[0-9]{8}$/.test(answer) && timingSafeEqual(Buffer.from(expected), Buffer.from(answer))
}
function mailText(address, subject, body) {
  if (!validAddress(address) || ![SUBJECT, 'Serotine destination verification'].includes(subject)) throw Error('Invalid local email destination.')
  return ['To: ' + address, 'Subject: ' + subject, 'MIME-Version: 1.0', 'Content-Type: text/plain; charset=UTF-8', '', body, ''].join('\r\n')
}
function sendMail(address, subject, body) {
  const text = mailText(address, subject, body)
  return new Promise((resolve, reject) => {
    const child = spawn('/usr/sbin/sendmail', ['-i', '-t'], { stdio: ['pipe', 'ignore', 'ignore'] })
    const timeout = setTimeout(() => { child.kill('SIGKILL'); reject(Error('Local mail submission timed out.')) }, 10_000)
    child.once('error', () => { clearTimeout(timeout); reject(Error('Local mail transport is unavailable.')) })
    child.once('close', code => { clearTimeout(timeout); code === 0 ? resolve() : reject(Error('Local mail submission failed.')) })
    child.stdin.on('error', () => { /* close/error determines the result */ })
    child.stdin.end(text)
  })
}

/** No user-provided text, address or event metadata can reach the transport through the binding. */
function dispatcher(registration, save, deliver, clock = Date.now) {
  let busy = false
  return async generation => {
    if (!validRegistration(registration) || generation !== registration.generation || busy) return false
    const now = clock()
    if (!Number.isSafeInteger(now) || now < registration.verifiedAt || (registration.sent.at(-1) ?? 0) > now - MIN_INTERVAL) return false
    const recent = registration.sent.filter(t => t > now - HOUR)
    if (recent.length >= 10) return false
    busy = true
    try {
      const next = [...recent, now]
      // Persist the reservation before any delivery, including across a process restart.
      save({ ...registration, sent: next })
      registration.sent = next
      await deliver(registration.address, SUBJECT, BODY)
      return true
    } catch { return false } // Never retry an uncertain delivery.
    finally { busy = false }
  }
}
function bindingForPage(page, registration, isActive, dispatch) {
  return async (source, ...args) => {
    try {
      const url = new URL(source.frame.url())
      if (source.page !== page || source.frame !== page.mainFrame() || url.origin !== registration.origin
        || !(url.pathname === '/chat' || url.pathname.startsWith('/chat/'))) return null
      if (args.length === 1 && args[0] === 'status') return { generation: registration.generation, active: isActive() }
      if (args.length === 2 && args[0] === 'wake' && args[1] === registration.generation && isActive()) return await dispatch(args[1])
    } catch { /* Fail closed for an unexpected frame or failed transport. */ }
    return null
  }
}

function privatePath(filename, directory = false) {
  const stat = fs.lstatSync(filename)
  if ((directory ? !stat.isDirectory() : !stat.isFile()) || (stat.mode & 0o077) || stat.uid !== process.getuid()) throw Error('Use an owner-only local companion directory and files.')
}
function writeState(dir, value) {
  const target = path.join(dir, 'state.json'), temp = path.join(dir, 'state-' + randomUUID())
  const fd = fs.openSync(temp, 'wx', 0o600)
  try { fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  try {
    fs.renameSync(temp, target)
    const parent = fs.openSync(dir, 'r')
    try { fs.fsyncSync(parent) } finally { fs.closeSync(parent) }
  } finally { fs.rmSync(temp, { force: true }) }
}
function readState(dir) {
  const target = path.join(dir, 'state.json')
  if (!fs.existsSync(target)) return { lastChallengeAt: 0, registration: null }
  privatePath(target)
  const value = JSON.parse(fs.readFileSync(target, 'utf8'))
  if (!value || !Number.isSafeInteger(value.lastChallengeAt) || value.lastChallengeAt < 0
    || (value.registration !== null && !validRegistration(value.registration))) throw Error('Invalid companion state. Stop and review the local files.')
  return value
}
async function main() {
  const mode = process.argv[2]
  if (!['configure', 'setup', 'run', 'revoke'].includes(mode) || process.argv.length !== 3) throw Error('Usage: node scripts/wake-bridge.cjs configure|setup|run|revoke')
  if (!['linux', 'darwin'].includes(process.platform) || process.getuid() === 0) throw Error('Use a trusted non-root Linux or macOS account.')
  process.umask(0o077)
  const dir = path.join(os.homedir(), '.serotine-wake-bridge')
  try { fs.mkdirSync(dir, { mode: 0o700 }) } catch (error) { if (error.code !== 'EEXIST') throw error }
  privatePath(dir, true)
  const lock = path.join(dir, 'lock')
  let fd
  try { fd = fs.openSync(lock, 'wx', 0o600) } catch { throw Error('The companion is already running or has a stale lock. Stop it before changing the destination.') }
  try {
    fs.writeFileSync(fd, String(process.pid))
    const state = readState(dir)
    if (mode === 'revoke') {
      writeState(dir, { ...state, registration: null })
      console.log('Destination revoked. Existing browser opt-ins cannot authorize a new destination.')
      return
    }
    if (mode === 'configure') {
      if (!process.stdin.isTTY || !process.stdout.isTTY) throw Error('Destination verification requires an interactive local terminal.')
      fs.accessSync('/usr/sbin/sendmail', fs.constants.X_OK)
      const rl = createInterface({ input: process.stdin, output: process.stdout })
      try {
        const origin = (await rl.question('Trusted Serotine origin (HTTPS or local development HTTP): ')).trim()
        const address = (await rl.question('Email inbox you own and can read: ')).trim()
        if (!validOrigin(origin) || !validAddress(address)) throw Error('Invalid origin or email address.')
        if (await rl.question('Send one ownership code to this email address? Type VERIFY: ') !== 'VERIFY') return
        const now = Date.now()
        if (now - state.lastChallengeAt < CHALLENGE_INTERVAL) throw Error('Wait ten minutes between verification attempts.')
        writeState(dir, { ...state, lastChallengeAt: now })
        const code = String(randomInt(100_000_000)).padStart(8, '0')
        await sendMail(address, 'Serotine destination verification', 'Your Serotine destination verification code is ' + code + '. Enter it only in the local setup terminal. It expires in ten minutes.')
        const answer = await rl.question('Code from that inbox: ')
        if (!codeMatches(code, answer, now + CHALLENGE_INTERVAL, Date.now())) throw Error('Destination was not verified.')
        writeState(dir, { lastChallengeAt: now, registration: { generation: randomUUID(), address, origin, verifiedAt: Date.now(), sent: [] } })
        console.log('Destination verified locally. Run setup to choose conversations; no wake permission is enabled yet.')
      } finally { rl.close() }
      return
    }
    if (!state.registration) throw Error('Configure and verify an owned destination first.')
    if (mode === 'run') fs.accessSync('/usr/sbin/sendmail', fs.constants.X_OK)
    if (mode === 'setup' && !process.stdin.isTTY) throw Error('Setup requires an interactive local terminal.')
    const { chromium } = require('playwright')
    const profile = path.join(dir, 'profile')
    fs.mkdirSync(profile, { recursive: true, mode: 0o700 }); privatePath(profile, true)
    const context = await chromium.launchPersistentContext(profile, { headless: mode === 'run', chromiumSandbox: true })
    let active = mode === 'run', pendingDelivery
    const stop = () => { active = false; void context.close().catch(() => {}) }
    process.once('SIGINT', stop); process.once('SIGTERM', stop)
    const closed = new Promise(resolve => context.once('close', resolve))
    try {
      const page = context.pages()[0] || await context.newPage()
      for (const extra of context.pages()) if (extra !== page) await extra.close()
      const registration = state.registration
      const dispatch = dispatcher(registration, next => writeState(dir, { ...state, registration: next }), sendMail)
      await context.exposeBinding('serotineLocalWake', bindingForPage(page, registration, () => active, async generation => {
        if (pendingDelivery) return false
        const delivery = dispatch(generation)
        pendingDelivery = delivery
        try { return await delivery } finally { pendingDelivery = undefined }
      }))
      await page.goto(registration.origin + '/chat')
      if (mode === 'setup') {
        console.log('Use the normal Serotine UI to restore/sign in, sync, and choose chats in Notifications and privacy. No wakes will be sent in setup.')
        const rl = createInterface({ input: process.stdin, output: process.stdout })
        try { await Promise.race([rl.question('Press Enter when setup is complete. '), closed]) } finally { rl.close() }
      } else {
        console.log('Local companion running. Keep this trusted device awake. Stop with Ctrl-C; no messages or addresses are logged.')
        await closed
      }
    } finally {
      active = false
      process.removeListener('SIGINT', stop); process.removeListener('SIGTERM', stop)
      await context.close().catch(() => {})
      // Keep the local exclusive lock until any already reserved submission finishes.
      await pendingDelivery?.catch(() => {})
    }
  } finally { fs.closeSync(fd); fs.rmSync(lock, { force: true }) }
}
module.exports = { SUBJECT, BODY, validAddress, validOrigin, codeMatches, mailText, dispatcher, bindingForPage }
if (require.main === module) main().catch(() => { console.error('Wake companion could not complete the requested operation. Check the local setup, permissions, mail transport and browser. No automatic retry was attempted.'); process.exitCode = 1 })
