const assert = require('node:assert/strict')
const { test } = require('node:test')
const fs = require('node:fs')
const path = require('node:path')
const ts = require('typescript')

const metadata = { id: 'synthetic', sha256: 'a'.repeat(64), size: 3 }
const blob = new Blob(['abc'])
const cacheKey = `${metadata.id}:${metadata.sha256}`

// Exercise the real cache module. Only the IDB/native boundary is mocked;
// request completion and transaction durability are independently controlled.
function harness({ durability = 'strict', native = false, rejectsOption = false } = {}) {
  const databases = new Map(), transactions = []
  let closed = 0
  const idb = { async openDB(name) {
    if (!databases.has(name)) databases.set(name, new Map())
    const records = databases.get(name)
    return {
      transaction(store, mode, options) {
        assert.equal(store, 'files'); assert.equal(mode, 'readwrite')
        if (rejectsOption && options) throw new TypeError('Unsupported options')
        let resolve, reject, pending
        const done = new Promise((yes, no) => { resolve = yes; reject = no })
        transactions.push({ options, commit() { records.set(pending.key, pending.value); resolve() }, abort() { reject(new Error('Commit failed')) } })
        return { durability: options ? durability : 'default', done,
          store: { async put(value, key) { pending = { key, value }; return key } } }
      },
      async get(_store, key) { return records.get(key) },
      close() { closed++ },
    }
  } }
  const filename = path.join(__dirname, '../lib/verified-attachment-cache.ts')
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(specifier => {
    if (specifier === 'idb') return idb
    if (specifier === './native-persistence') return { nativeStorageLimits: () => native ? { fileBytes: 16 * 1024 ** 2 } : undefined }
    throw new Error(`Unexpected dependency ${specifier}`)
  }, module, module.exports)
  return { cache: module.exports, databases, transactions, closed: () => closed }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('strict cache receipt waits for transaction completion; request success alone is insufficient', async () => {
  const h = harness()
  let settled = false
  const write = h.cache.cacheVerifiedAttachment('owner', metadata, blob).then(value => { settled = true; return value })
  await tick()
  assert.deepEqual(h.transactions[0].options, { durability: 'strict' })
  assert.equal(settled, false)
  assert.equal(await h.cache.getVerifiedAttachment('owner', metadata), undefined)
  h.transactions[0].commit()
  assert.equal(await write, true)
  const saved = await h.cache.getVerifiedAttachment('owner', metadata)
  assert.equal(saved.receiptReady, true)
  assert.equal(await saved.blob.text(), 'abc')
  assert.equal(await h.cache.getVerifiedAttachment('other-owner', metadata), undefined)
  assert.equal(h.closed(), 4)
})

test('relaxed/unsupported transactions preserve the file but never authorize a completion on reopen', async () => {
  for (const settings of [{ durability: 'relaxed' }, { rejectsOption: true }]) {
    const h = harness(settings)
    const write = h.cache.cacheVerifiedAttachment('owner', metadata, blob)
    await tick(); h.transactions[0].commit()
    assert.equal(await write, false)
    const saved = await h.cache.getVerifiedAttachment('owner', metadata)
    assert.equal(saved.receiptReady, false)
    assert.equal(await saved.blob.text(), 'abc')
  }
})

test('legacy records and cache loss cannot authorize a new receipt', async () => {
  const h = harness(), records = new Map([[cacheKey, { id: metadata.id, digest: metadata.sha256, size: 3, blob }]])
  h.databases.set('serotine-verified-attachments:owner', records)
  assert.equal((await h.cache.getVerifiedAttachment('owner', metadata)).receiptReady, false)
  records.clear()
  assert.equal(await h.cache.getVerifiedAttachment('owner', metadata), undefined)
})

test('native completion still waits for the durable snapshot barrier and commit failures reject', async () => {
  const h = harness({ native: true })
  const write = h.cache.cacheVerifiedAttachment('owner', metadata, blob)
  await tick()
  assert.equal(h.transactions[0].options, undefined)
  h.transactions[0].abort()
  await assert.rejects(write, /Commit failed/)
  assert.equal(await h.cache.getVerifiedAttachment('owner', metadata), undefined)
  const retry = h.cache.cacheVerifiedAttachment('owner', metadata, blob)
  await tick(); h.transactions[1].commit()
  assert.equal(await retry, true)
  assert.equal((await h.cache.getVerifiedAttachment('owner', metadata)).receiptReady, true)
})
