const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')
const root = path.resolve(__dirname, '..')

// Exercise actual component handlers with inert controls and local fixture data.
function harness(relative, exportName, props) {
  const slots = [], cache = new Map()
  let cursor = 0, elapsed = 0, tree
  const react = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial; return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
    useRef(initial) { const i = cursor++; if (!(i in slots)) slots[i] = { current: initial }; return slots[i] },
    useId() { cursor++; return 'fixture-id' },
    useEffect() { cursor++ },
  }
  const ui = new Proxy({}, { get: (_target, key) => String(key) })
  class Clock extends Date { static now() { return 10000 + elapsed } }
  function load(file) {
    if (cache.has(file)) return cache.get(file).exports
    const module = { exports: {} }; cache.set(file, module)
    const out = ts.transpileModule(fs.readFileSync(path.join(root, file), 'utf8'), { fileName: file, compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
    new Function('require', 'module', 'exports', 'Date', out)(name => {
      if (name === 'react') return react
      if (name === '@/lib/focus') return load('lib/focus.ts')
      if (name === '@/lib/peer-mode') return { PEER_ONLY: false }
      if (name === '@/lib/identity') return { IdentityConflictError: Error, loadArchivedIdentities: async () => [], shortAddress: x => x }
      if (name === '@/lib/full-backup') return { backupFileLimit: () => 1e8 }
      if (name === '@/lib/protocol') return { MAX_MESSAGE_LENGTH: 8000 }
      if (name.startsWith('@/')) return ui
      return require(name)
    }, module, module.exports, Clock)
    return module.exports
  }
  const render = load(relative)[exportName]
  function walk(node, predicate) {
    if (Array.isArray(node)) return node.flatMap(child => walk(child, predicate))
    if (!node || typeof node !== 'object') return []
    return [...(predicate(node) ? [node] : []), ...walk(node.props?.children, predicate)]
  }
  function label(node) { return Array.isArray(node) ? node.map(label).join('') : typeof node === 'string' ? node : node?.props ? label(node.props.children) : '' }
  function view() { cursor = 0; tree = render(props); return tree }
  function button(name) { const b = walk(view(), n => (n.type === 'button' || n.type === 'Button') && label(n) === name)[0]; assert.ok(b, `expected ${name}`); return b }
  return { view, button, wait(ms) { elapsed += ms }, find(type) { return walk(view(), n => n.type === type)[0] } }
}

test('quick pointer repeat near a backup mode button does not dismiss the recentered dialog', () => {
  const h = harness('components/account-tools.tsx', 'AccountTools', { identity: { publicKey: 'fixture' }, open: true, onOpenChange() {} })
  h.button('Security').props.onClick({ detail: 1, clientX: 100, clientY: 80 })
  const outside = (x, y) => { let prevented = false; h.find('DialogContent').props.onPointerDownOutside?.({ detail: { originalEvent: { clientX: x, clientY: y } }, preventDefault() { prevented = true } }); return prevented }
  assert.equal(outside(102, 81), true, 'the next same-position press must not dismiss the dialog')
  assert.equal(outside(300, 300), false, 'a different outside press remains deliberate')
  h.wait(501)
  assert.equal(outside(102, 81), false, 'after the repeat window outside dismissal works')
  h.button('Restore').props.onClick({ detail: 1, clientX: 80, clientY: 90 })
  assert.ok(h.find('DialogTitle'))
  assert.equal(outside(80, 90), true)
})

test('group admin stays in dissolve mode when membership updates; no leave fallback', () => {
  let left = 0, dissolved = 0
  const props = { groupName: 'Local fixture', members: [{ pub: 'admin', label: 'Admin' }], candidates: [], canManage: true, left: false, ownerPub: 'admin', myPub: 'admin', pendingInvitations: [], onRename: async () => {}, onAdd: async () => {}, onRemove: async () => {}, onLeave: async () => { left++ }, onDissolve: async () => { dissolved++ }, onRevoke: async () => {} }
  const h = harness('components/chat/conversation-controls.tsx', 'GroupSettings', props)
  h.button('Dissolve group').props.onClick()
  props.canManage = false // transient membership reconciliation
  const blocked = h.button('Dissolve group')
  assert.equal(blocked.props.disabled, true)
  blocked.props.onClick?.()
  assert.equal(left, 0); assert.equal(dissolved, 0)
  props.canManage = true
  const ready = h.button('Dissolve group')
  assert.equal(ready.props.disabled, false)
  ready.props.onClick()
  assert.equal(left, 0); assert.equal(dissolved, 1)
})
