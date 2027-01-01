// Fail before running a suite against stale or missing Rust bindings.
const assert = require('node:assert/strict')
const { resolve } = require('node:path')
const dir = process.env.SEROTINE_WASM_DIR || resolve(__dirname, '../pkg')
const engine = require(resolve(dir, 'serotine_client_compat.js'))
for (const method of ['messagingModel', 'profileImage', 'backupPreferenceError', 'heldForKeys', 'readPairingCode', 'directFrames', 'DirectAssembly']) {
  assert.equal(typeof engine[method], 'function', 'Missing client method ' + method)
}
if (process.env.SEROTINE_V5_PREVIEW === '1' || process.env.SEROTINE_V5_MIGRATION === '1') {
  for (const method of ['witnessesV5', 'directoryV5', 'sealV5', 'commitVault']) {
    assert.equal(typeof engine[method], 'function', 'Rebuild with v5 enabled for ' + method)
  }
}
globalThis.__SEROTINE_CLIENT__ = engine
