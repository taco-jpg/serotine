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

test('a two-account rollout is selected only with the reviewed hashes and pins', async () => {
  const { resolveV5Build: resolve } = await config
  const canaryAccountHashes = ['a'.repeat(64), 'b'.repeat(64)]
  const staged = { ...enabled, canaryAccountHashes }
  assert.deepEqual(resolve(production, staged), { ...v5, canaryAccountHashes })
  assert.deepEqual(resolve(branch, staged), v4)
  const env = { SEROTINE_V5_MIGRATION: '1', SEROTINE_V5_WITNESS_KEYS: pins.join(','),
    SEROTINE_V5_CANARY_HASHES: canaryAccountHashes.join(',') }
  assert.deepEqual(resolve(env, disabled), { ...v5, canaryAccountHashes })
  assert.throws(() => resolve({ ...production, ...env }, staged), /conflict/)
  assert.throws(() => resolve({ ...env, SEROTINE_V5_MIGRATION: '0' }, disabled), /require migration/)
  assert.throws(() => resolve(branch, { ...disabled, canaryAccountHashes }), /Invalid config/)
  for (const bad of [null, [], ['invalid', '0'.repeat(64)], [canaryAccountHashes[0]],
    [canaryAccountHashes[0], canaryAccountHashes[0]], [...canaryAccountHashes, '0'.repeat(64)], pins]) {
    assert.throws(() => resolve(branch, { ...enabled, canaryAccountHashes: bad }), /canary/)
  }
})

test('canary enrollment uses the lower-case address text and leaves unrelated accounts on v4', async () => {
  const { buildSync } = require('esbuild')
  const { createHash } = require('node:crypto')
  const accounts = [keys(), keys()]
  const hashes = accounts.map(owner => createHash('sha256').update(owner).digest('hex'))
  const result = buildSync({ entryPoints: ['lib/v5/witness.ts'], bundle: true, platform: 'node', format: 'cjs',
    define: { __SEROTINE_V5_MIGRATION__: 'true', __SEROTINE_V5_CANARY_HASHES__: JSON.stringify(hashes) }, write: false })
  const module = { exports: {} }
  new Function('module', 'exports', 'require', result.outputFiles[0].text)(module, module.exports, require)
  const { migrating } = module.exports
  for (const account of accounts) assert.equal(await migrating(account), true)
  assert.equal(await migrating(keys()), false)
})

test('deployment verification requires the expected phase, pins, revision and working recovery download', async () => {
  const { identifyBuild } = await config
  const { verifyDeployment } = await import('../scripts/verify-v5-deployment.mjs')
  const { createHash } = require('node:crypto')
  const sha = 'a'.repeat(40)
  const expected = identifyBuild(sha, v5)
  const origin = 'https://release.example.org'
  const app = '/assets/app-ABC123.js', recovery = '/assets/recovery-XYZ987.js'
  const paths = [app, recovery]
  const artifacts = Object.fromEntries(paths.map(path => [path, {
    bytes: path.length, sha256: createHash('sha256').update(path).digest('hex'),
  }]))
  const contents = {
    '/healthz': JSON.stringify({ service: 'serotine', runtime: 'rust', ok: true, build: expected }),
    '/': `<meta name="serotine-build" content="${expected}"><meta name="serotine-v5-recovery" content="${recovery}"><script type="module" src="${app}"></script>`,
    '/asset-manifest.json': JSON.stringify({ javascript: app, artifacts }),
    [app]: app, [recovery]: recovery,
  }
  const read = async (url, init) => {
    assert.equal(new URL(url).origin, origin)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    return new Response(contents[new URL(url).pathname])
  }
  assert.deepEqual((await verifyDeployment(origin, expected, read)).assets, paths)
  for (const wrong of [identifyBuild('b'.repeat(40), v5), identifyBuild(sha, { ...v5, witnesses: [...pins].reverse() }),
    identifyBuild(sha, { ...v5, canaryAccountHashes: ['0'.repeat(64), '1'.repeat(64)] })]) {
    await assert.rejects(verifyDeployment(origin, wrong, read), /Worker health/)
  }
  await assert.rejects(verifyDeployment('http://release.example.org', expected, read), /HTTPS/)
  contents[recovery] = 'stale content'
  await assert.rejects(verifyDeployment(origin, expected, read), /Asset mismatch/)
  contents['/'] = contents['/'].replace(expected, 'different')
  await assert.rejects(verifyDeployment(origin, expected, read), /Browser revision/)
})

test('staging snapshots use their own Worker, D1, R2 and local Durable Objects', async () => {
  const { stagingConfig } = await import('../scripts/v5-staging.mjs')
  const { experimental_readRawConfig } = await import('wrangler')
  const { rawConfig: prod } = experimental_readRawConfig({ config: 'wrangler.rust.toml' })
  const isolated = { STAGING_WORKER: 'fixture', STAGING_D1_DATABASE: 'fixture-db',
    STAGING_D1_ID: '99999999-aaaa-bbbb-cccc-000000000001', STAGING_R2_BUCKET: 'fixture-files',
    STAGING_ORIGIN: 'https://fixture.example.workers.dev' }
  const original = JSON.stringify(prod)
  const config = stagingConfig(prod, isolated)
  assert.equal(config.workers_dev, true)
  assert.equal(config.name, isolated.STAGING_WORKER)
  assert.equal(config.d1_databases[0].database_id, isolated.STAGING_D1_ID)
  assert.equal(config.r2_buckets[0].bucket_name, isolated.STAGING_R2_BUCKET)
  assert.equal(config.durable_objects.bindings.length, 2)
  assert.deepEqual(config.durable_objects, prod.durable_objects)
  assert.deepEqual(config.migrations, prod.migrations)
  assert.equal(JSON.stringify(prod), original)
  const custom = stagingConfig({ ...prod, routes: ['example.org/*'], services: [{}],
    durable_objects: { bindings: [{ ...prod.durable_objects.bindings[0], script_name: prod.name }] } },
    { ...isolated, STAGING_ORIGIN: 'https://staging.example.org' })
  assert.equal(custom.workers_dev, false)
  assert.equal(custom.routes, undefined)
  assert.equal(custom.services, undefined)
  assert.equal(custom.durable_objects.bindings[0].script_name, undefined)
  for (const change of [{ STAGING_WORKER: prod.name, STAGING_ORIGIN: 'https://stage.example.org' },
    { STAGING_D1_DATABASE: prod.d1_databases[0].database_name },
    { STAGING_D1_ID: prod.d1_databases[0].database_id.toUpperCase() },
    { STAGING_D1_ID: undefined }, { STAGING_R2_BUCKET: prod.r2_buckets[0].bucket_name },
    { STAGING_ORIGIN: 'https://serotine.peni667.org' }, { STAGING_ORIGIN: 'https://other.example.workers.dev' },
    { STAGING_ORIGIN: 'http://stage.example.org' }, { STAGING_ORIGIN: 'https://stage.example.org/path' }]) {
    assert.throws(() => stagingConfig(prod, { ...isolated, ...change }))
  }
})

test('staging requires matching phase, HEAD, both built assets and separate witnesses', async () => {
  const { checkStagingBuild: check } = await import('../scripts/v5-staging.mjs')
  const { identifyBuild } = await config
  const sha = 'b'.repeat(40)
  const base = { SEROTINE_BUILD_REVISION: sha }
  const migrating = { ...base, SEROTINE_V5_MIGRATION: '1', SEROTINE_V5_WITNESS_KEYS: pins.join(',') }
  const hashes = ['1'.repeat(64), '2'.repeat(64)]
  for (const [phase, selection, env] of [['v4', v4, base], ['migration', v5, migrating],
    ['canary', { ...v5, canaryAccountHashes: hashes }, { ...migrating, SEROTINE_V5_CANARY_HASHES: hashes.join(',') }]]) {
    const build = identifyBuild(sha, selection)
    const html = `<meta name="serotine-build" content="${build}">`
    const wasm = Buffer.from(build)
    assert.equal(check(phase, sha, env, disabled, html, wasm), build)
    assert.throws(() => check(phase, sha, { ...env, WORKERS_CI: '1' }, disabled, html, wasm))
    assert.throws(() => check(phase, 'c'.repeat(40), env, disabled, html, wasm))
    assert.throws(() => check(phase, sha, env, disabled, '', wasm))
    assert.throws(() => check(phase, sha, env, disabled, html, Buffer.alloc(0)))
    assert.throws(() => check(phase === 'canary' ? 'migration' : 'canary', sha, env, disabled, html, wasm))
    if (phase !== 'v4') assert.throws(() => check(phase, sha, env, enabled, html, wasm), /separate witnesses/)
  }
})
