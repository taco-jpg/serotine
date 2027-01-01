const fs = require('node:fs')
const path = require('node:path')
const { spawn } = require('node:child_process')

/** The server people really use, with the built client and storage of its own. Build both first:
 * `npm run build:client` and `cargo build -p serotine-server`. */
exports.spawnNativeServer = function spawnNativeServer({ root, port, artifacts, log, env = {}, assets = path.join(root, 'dist/client') }) {
  const executable = process.env.SEROTINE_RUST_SERVER || path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug', process.platform === 'win32' ? 'serotine-server.exe' : 'serotine-server')
  if (!fs.existsSync(executable)) throw new Error('Build the server first: cargo build -p serotine-server')
  if (!fs.existsSync(path.join(assets, 'index.html'))) throw new Error('Build the client first: npm run build:client')
  return spawn(executable, ['--listen', `127.0.0.1:${port}`, '--public-origin', `http://127.0.0.1:${port}`,
    '--database', path.join(artifacts, 'relay.sqlite3'), '--objects', path.join(artifacts, 'objects'), '--assets', assets],
  { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: 'false', ...env }, stdio: ['ignore', log, log] })
}
