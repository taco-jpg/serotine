const fs = require('node:fs')
const path = require('node:path')
const { execFileSync, spawn } = require('node:child_process')

/** The server people really use, with the built client and storage of its own. Whatever is missing is
 * built first; run `npm run build:client` yourself to test newer client changes. */
exports.spawnNativeServer = function spawnNativeServer({ root, port, artifacts, log, env = {}, origin = `http://127.0.0.1:${port}`, assets = path.join(root, 'dist/client') }) {
  const build = (command, args) => execFileSync(command, args, { cwd: root, stdio: 'inherit' })
  const executable = process.env.SEROTINE_RUST_SERVER || path.join(process.env.CARGO_TARGET_DIR || path.join(root, 'target'), 'debug', process.platform === 'win32' ? 'serotine-server.exe' : 'serotine-server')
  if (!fs.existsSync(executable) && !process.env.SEROTINE_RUST_SERVER) build('cargo', ['build', '--locked', '-p', 'serotine-server'])
  if (!fs.existsSync(path.join(assets, 'index.html'))) build(process.execPath, [path.join(root, 'scripts/build-client.mjs')])
  return spawn(executable, ['--listen', `127.0.0.1:${port}`, '--public-origin', origin,
    '--database', path.join(artifacts, 'relay.sqlite3'), '--objects', path.join(artifacts, 'objects'), '--assets', assets],
  { cwd: root, env: { ...process.env, SUMMARY_AI_ENABLED: 'false', ...env }, stdio: ['ignore', log, log] })
}
