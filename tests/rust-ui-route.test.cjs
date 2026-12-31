const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const source = fs.readFileSync(path.join(__dirname, '../browser/route-selection.ts'), 'utf8')
const moduleExports = {}
new Function('exports', ts.transpileModule(source, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText)(moduleExports)
const { RouteKind: K, createRouteSelector, resolveRoute, normalizePathname } = moduleExports

const group = 'group:12345678-1234-4234-8234-123456789abc'
const direct = '04' + 'ab'.repeat(64)
// Synthetic validator fixture; the existing conversation-route tests exercise
// the real protocol regexes and canonicalization. Production uses that helper.
function parseAddress(segment) {
  try {
    const address = decodeURIComponent(segment).toLowerCase()
    return address === group || address === direct ? address : null
  } catch { return null }
}
function reference(pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  const match = /^\/chat\/([^/]+)$/.exec(path)
  const address = match ? parseAddress(match[1]) : null
  const kind = path === '/' ? K.Landing : path === '/login' ? K.Login
    : path === '/chat' ? K.Inbox : path === '/chat/communities' ? K.Communities
    : address ? K.Conversation : K.NotFound
  return { path, kind, address, chatRoute: path === '/chat' || path === '/chat/communities' || !!address }
}

const paths = [
  '/', '//', '///', '', '/login', '/login///', '/Login', '/chat', '/chat/',
  '/chat/communities', '/chat/communities///', '/chat/COMMUNITIES',
  '/chat/' + direct, '/chat/' + direct.toUpperCase() + '///',
  '/chat/' + group, '/chat/' + encodeURIComponent(group).toUpperCase(),
  '/chat/' + group + '/extra', '/chat//extra', '/chat/%', '/chat/%FF',
  '/chat/group%253A' + group.slice(6), '/chat/' + direct + '%2F',
  '/chat/%00', '/chat/🦋', '/chat/' + 'x'.repeat(4097), '/chat/' + '🦋'.repeat(1100),
  '/chat/\n', '/chat/a/\n', '/chat/\uD800', '/not-found',
]
// Deterministic adversarial paths; no external inputs or random identities.
for (const prefix of ['/', '/chat/', '/chat//', '/login', '/CHAT/']) {
  for (const segment of ['', 'a', '/', '%2f', 'group%3A', direct, group, 'communities', '\n', 'é', '\uD800']) {
    for (const suffix of ['', '/', '///', '/a']) paths.push(prefix + segment + suffix)
  }
}

function verify(selector) {
  for (const pathname of paths) {
    assert.deepEqual(resolveRoute(pathname, selector, parseAddress), reference(pathname), JSON.stringify(pathname))
  }
}

test('default route dispatch matches the previous static entry', () => {
  const selector = createRouteSelector()
  verify(selector)
  assert.equal(selector.engine, 'typescript')
})

test('corrupt module and unavailable WebAssembly fall back without breaking navigation', () => {
  verify(createRouteSelector('not a module'))
  const saved = globalThis.WebAssembly
  try {
    globalThis.WebAssembly = undefined
    verify(createRouteSelector('AGFzbQEAAAA='))
  } finally { globalThis.WebAssembly = saved }
})

test('compiled Rust/Wasm exactly matches route dispatch and reports actual execution', {
  skip: process.env.SEROTINE_RUST_UI !== '1',
}, async () => {
  const { buildRouteWasm } = await import('../scripts/build-route-wasm.mjs')
  const bytes = await buildRouteWasm()
  const selector = createRouteSelector(bytes.toString('base64'))
  verify(selector)
  for (const pathname of paths) {
    const normalized = normalizePathname(pathname)
    selector.classify(normalized)
    assert.equal(selector.engine, Buffer.byteLength(normalized, 'utf8') <= 4096 ? 'rust-wasm' : 'typescript', JSON.stringify(pathname))
  }
})
