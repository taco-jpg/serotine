const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const test = require('node:test')
const ts = require('typescript')

const source = ts.transpileModule(fs.readFileSync(path.join(__dirname, '../lib/when-quiet.ts'), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
}).outputText
function fixture(t) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const window = new EventTarget(), document = new EventTarget(), module = { exports: {} }
  document.visibilityState = 'visible'
  new Function('window', 'document', 'module', 'exports', source)(window, document, module, module.exports)
  return { window, document, whenQuiet: module.exports.whenQuiet }
}

test('work waits until nobody has pressed, moved or scrolled for a while, and then runs once', t => {
  const { window, whenQuiet } = fixture(t)
  let runs = 0
  whenQuiet(() => { runs++ }, 500)
  for (const name of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'touchstart']) {
    t.mock.timers.tick(400); window.dispatchEvent(new Event(name))
  }
  t.mock.timers.tick(499); assert.equal(runs, 0)
  t.mock.timers.tick(1); assert.equal(runs, 1)
  window.dispatchEvent(new Event('keydown')); t.mock.timers.tick(5_000)
  assert.equal(runs, 1)
})

test('work waits for a hidden page to be shown and can be called off', t => {
  const { window, document, whenQuiet } = fixture(t)
  let runs = 0
  document.visibilityState = 'hidden'
  const stop = whenQuiet(() => { runs++ }, 500)
  t.mock.timers.tick(5_000); assert.equal(runs, 0)
  document.visibilityState = 'visible'; document.dispatchEvent(new Event('visibilitychange'))
  t.mock.timers.tick(499); stop(); window.dispatchEvent(new Event('keydown')); t.mock.timers.tick(5_000)
  assert.equal(runs, 0)
})

test('work waits while something is open', t => {
  const { whenQuiet } = fixture(t)
  let runs = 0, free = false
  whenQuiet(() => { runs++ }, 500, () => free)
  t.mock.timers.tick(5_000); assert.equal(runs, 0)
  free = true; t.mock.timers.tick(500); assert.equal(runs, 1)
})
