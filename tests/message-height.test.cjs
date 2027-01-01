const { test } = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const esbuild = require('esbuild')

const output = esbuild.buildSync({ entryPoints: [path.resolve(__dirname, '../lib/message-height.ts')], bundle: true, write: false, format: 'cjs', platform: 'node' }).outputFiles[0].text
const module_ = { exports: {} }
new Function('module', 'exports', 'require', output)(module_, module_.exports, require)
const { inRun, messageHeights } = module_.exports
const at = new Date(2026, 0, 5, 12).getTime()
const note = (content, extra = {}) => ({ id: content.slice(0, 8), senderPubKey: 'a', content, timestamp: at, delivery: 'sent', ...extra })
const view = { width: 1280, group: false, owner: 'me' }

test('a guessed height follows the text, the day and what the message carries', () => {
  const [first, next, other] = messageHeights([note('hello'), note('again', { timestamp: at + 1000 }), note('later', { timestamp: at + 36e5 })], view)
  assert.deepEqual([first, next, other], [90, 38, 48])
  const [, tall] = messageHeights([note('hello'), note(Array.from({ length: 300 }, () => 'a line').join('\n'), { timestamp: at + 36e5 })], view)
  assert.ok(tall >= 300 * 20 && tall < 300 * 20 * 1.1, `a long message was guessed at ${tall}`)
  assert.ok(messageHeights([note('a'), note('x'.repeat(400), { timestamp: at + 36e5 })], { ...view, width: 390 })[1] > messageHeights([note('a'), note('x'.repeat(400), { timestamp: at + 36e5 })], view)[1], 'text wraps sooner on a phone')
})

test('only messages sent close together by one person form a run', () => {
  assert.equal(inRun(note('a'), note('b', { timestamp: at + 1000 })), true)
  assert.equal(inRun(note('a'), note('b', { timestamp: at + 6 * 60_000 })), false)
  assert.equal(inRun(note('a'), note('b', { senderPubKey: 'b' })), false)
  assert.equal(inRun(note('a', { delivery: 'failed' }), note('b')), false)
  assert.equal(inRun(undefined, note('b')), false)
})
