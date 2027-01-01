// Exercise the actual Rust HTTP implementation with a test verifier and
// disposable browser. No test mode or alternate verifier in the production CLI.
const { spawn, execFileSync } = require('node:child_process')
const { createInterface } = require('node:readline')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
async function startEndpoint(controller, verify) {
  const target = path.resolve(root, process.env.HOSTED_TARGET || process.env.CARGO_TARGET_DIR || 'target')
  execFileSync('cargo', ['build', '--locked', '--target-dir', target, '-p', 'serotine-hosted', '--example', 'synthetic'], { cwd: root, stdio: 'pipe' })
  const test = spawn(path.join(target, 'debug', 'examples', 'synthetic' + (process.platform === 'win32' ? '.exe' : '')),
    [], { cwd: root, stdio: ['pipe', 'pipe', 'inherit'] })
  const close = () => { if (test.exitCode === null) test.kill() }
  process.once('exit', close)
  const lines = createInterface({ input: test.stdout, terminal: false, crlfDelay: Infinity })
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { close(); reject(Error('Rust fixture startup timed out.')) }, 15000)
    test.once('error', reject)
    test.once('exit', () => {
      process.off('exit', close)
      clearTimeout(timer)
      reject(Error('Rust fixture exited during startup.'))
    })
    test.stdin.on('error', close)
    lines.on('line', async line => {
      try {
        const c = JSON.parse(line)
        let value = {}
        if (c.op === 'listening') {
          clearTimeout(timer)
          resolve({ url: 'http://127.0.0.1:' + c.port, close })
        } else if (c.op === 'verify') value = await verify(c.token)
        else if (c.op === 'call') value = await controller.call(c.name, c.args)
        else throw Error()
        test.stdin.write(JSON.stringify({ ok: true, value }) + '\n')
      } catch { test.stdin.write('{"ok":false}\n') }
    })
  })
}
module.exports = { startEndpoint }
