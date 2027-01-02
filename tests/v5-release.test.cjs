const test = require('node:test')
const assert = require('node:assert/strict')
const { createECDH } = require('node:crypto')

const config = import('../scripts/v5-build-config.mjs')
const production = { WORKERS_CI: '1', WORKERS_CI_BRANCH: 'main' }
const branch = { ...production, WORKERS_CI_BRANCH: 'feature' }
const keys = () => createECDH('prime256v1').generateKeys('hex', 'uncompressed')
const pins = [keys(), keys()]
const enabled = { migration: true, witnessPublicKeys: pins }
const disabled = { migration: false, witnessPublicKeys: [] }
const v4 = { migration: false, preview: false, witnesses: [] }
const v5 = { migration: true, preview: true, witnesses: pins }

test('only Workers Builds on main selects the reviewed release from the repository', async () => {
  const { resolveV5Build: resolve } = await config
  assert.deepEqual(resolve(production, enabled), v5)
  assert.deepEqual(resolve(production, disabled), v4)
  assert.deepEqual(resolve(branch, enabled), v4)
  assert.deepEqual(resolve({ WORKERS_CI_BRANCH: 'main' }, enabled), v4)
  assert.deepEqual(resolve({}, enabled), v4)
  assert.throws(() => resolve({ WORKERS_CI: '1' }, enabled), /WORKERS_CI_BRANCH/)
})

test('PR checks reject malformed releases before deployment', async () => {
  const { resolveV5Build: resolve } = await config
  for (const witnessPublicKeys of [[], [pins[0]], [pins[0], pins[0]], [pins[0], '04' + '0'.repeat(128)],
    [pins[0], [pins[1]]], pins.join(','), Array.from({ length: 9 }, keys)]) {
    assert.throws(() => resolve(branch, { migration: true, witnessPublicKeys }))
  }
  for (const invalid of [null, {}, { ...enabled, migration: 'true' }, { ...enabled, migration: false },
    { ...enabled, unexpected: true }]) {
    assert.throws(() => resolve(branch, invalid), /Invalid config/)
  }
})

test('conflicting settings cannot downgrade a release or replace its approved keys', async () => {
  const { resolveV5Build: resolve } = await config
  for (const change of [{ SEROTINE_V5_MIGRATION: '0' }, { SEROTINE_V5_PREVIEW: '1' },
    { SEROTINE_V5_WITNESS_KEYS: [...pins].reverse().join(',') }, { SEROTINE_V5_WITNESS_KEYS: '' }]) {
    assert.throws(() => resolve({ ...production, ...change }, enabled), /conflict/)
  }
  const local = { SEROTINE_V5_MIGRATION: '1', SEROTINE_V5_WITNESS_KEYS: pins.join(',') }
  assert.deepEqual(resolve({ ...production, ...local }, enabled), v5)
  assert.deepEqual(resolve(local, disabled), v5)
  const other = [keys(), keys()]
  assert.deepEqual(resolve({ SEROTINE_V5_PREVIEW: '1', SEROTINE_V5_WITNESS_KEYS: other.join(',') }, enabled),
    { migration: false, preview: true, witnesses: other })
})

test('Workers Builds cannot activate v5 from dashboard variables alone', async () => {
  const { resolveV5Build: resolve } = await config
  const overrides = [
    { SEROTINE_V5_MIGRATION: '1', SEROTINE_V5_WITNESS_KEYS: pins.join(',') },
    { SEROTINE_V5_PREVIEW: '1' },
    { SEROTINE_V5_WITNESS_KEYS: pins.join(',') },
  ]
  for (const [env, file] of [[production, disabled], [branch, disabled], [branch, enabled]]) {
    for (const change of overrides) assert.throws(() => resolve({ ...env, ...change }, file), /conflict/)
    assert.deepEqual(resolve({ ...env, SEROTINE_V5_MIGRATION: '0', SEROTINE_V5_PREVIEW: '0' }, file), v4)
  }
})
