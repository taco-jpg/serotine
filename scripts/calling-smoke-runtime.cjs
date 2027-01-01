const assert = require('node:assert/strict')
const fs = require('node:fs')
const net = require('node:net')
const path = require('node:path')
const { spawn } = require('node:child_process')
const { setTimeout: delay } = require('node:timers/promises')

function localOrigin(value) {
  const url = new URL(value)
  assert.ok(['http:', 'https:'].includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname), 'Calling smoke requires an isolated loopback Rust runtime')
  assert.equal(url.username + url.password + url.search + url.hash, '', 'Use a plain loopback origin without credentials or parameters')
  assert.equal(url.pathname, '/', 'Use the runtime origin without a path')
  return url.origin
}

async function unusedPort(port) {
  const listener = net.createServer()
  await new Promise((resolve, reject) => {
    listener.once('error', reject)
    listener.listen(port, '127.0.0.1', resolve)
  })
  await new Promise((resolve, reject) => listener.close(error => error ? reject(error) : resolve()))
}

// Default: the compiled Rust Worker and a fresh local store. TURN qualification
// requires a separately provisioned, isolated local runtime, not production.
async function callingRuntime(root, port, artifacts) {
  const external = process.env.SEROTINE_BROWSER_ORIGIN
  const origin = localOrigin(external || `http://127.0.0.1:${port}`)
  const logPath = path.join(artifacts, 'server.log')
  let server, log, serverError, closed, stopping
  const stop = () => stopping ??= (async () => {
    if (server) {
      if (!serverError && server.exitCode === null && server.signalCode === null) server.kill('SIGTERM')
      await Promise.race([closed, delay(5000, undefined, { ref: false })])
      if (!serverError && server.exitCode === null && server.signalCode === null) server.kill('SIGKILL')
      await closed
    }
    if (log !== undefined) fs.closeSync(log)
  })()
  try {
    if (!external) {
      assert.notEqual(process.env.SEROTINE_CALL_SMOKE_BLOCK_DIRECT, '1', 'TURN qualification requires SEROTINE_BROWSER_ORIGIN pointing to an isolated, TURN-enabled local Rust Worker')
      assert.ok(fs.existsSync(path.join(root, 'dist/worker/index.js')), 'Build the Rust Worker with npm run build first')
      assert.ok(fs.existsSync(path.join(root, 'dist/client/index.html')), 'Build the static browser with npm run build first')
      const listenPort = Number(port)
      assert.ok(Number.isInteger(listenPort) && listenPort > 0 && listenPort < 65536, 'Use a valid local port')
      await unusedPort(listenPort)
      fs.mkdirSync(artifacts, { recursive: true })
      const persist = fs.mkdtempSync(path.join(artifacts, 'isolated-storage-'))
      log = fs.openSync(logPath, 'w')
      server = spawn(process.execPath, [path.join(root, 'node_modules/wrangler/bin/wrangler.js'), 'dev', '--config', 'wrangler.rust.toml', '--local', '--port', String(listenPort), '--ip', '127.0.0.1', '--inspector-port', '0', '--persist-to', persist,
        '--var', 'SUMMARY_AI_ENABLED:false', '--var', 'CALL_TURN_KEY_ID:', '--var', 'CALL_TURN_API_TOKEN:', '--var', 'CALL_STUN_URLS:stun:127.0.0.1:9'],
      { cwd: root, env: { ...process.env, CI: 'true', WRANGLER_SEND_METRICS: 'false' }, stdio: ['ignore', log, log] })
      closed = new Promise(resolve => server.once('close', resolve))
      server.on('error', error => { serverError = error })
    }
    const deadline = Date.now() + 120000
    while (Date.now() < deadline) {
      if (serverError || (server && (server.exitCode !== null || server.signalCode !== null))) throw new Error(`Local Rust Worker failed; see ${logPath}`)
      try {
        const response = await fetch(`${origin}/healthz`, { signal: AbortSignal.timeout(3000), redirect: 'error' })
        if (response.ok && (await response.json()).runtime === 'rust') return { origin, stop }
      } catch { /* Wait for the local Rust Worker. Never follow redirects. */ }
      await delay(250)
    }
    throw new Error(`Local Rust Worker did not become ready: ${external ? origin : logPath}`)
  } catch (error) { await stop(); throw error }
}

module.exports = { callingRuntime, localOrigin }
