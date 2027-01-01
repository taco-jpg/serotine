import assert from "node:assert/strict"
import { test } from "node:test"
import { createRequire } from "node:module"

const client = createRequire(import.meta.url)("../pkg/serotine_client_compat.js")
const upload = {
  id: "11111111-2222-4333-8444-555555555555",
  chunks: 2,
  size: 4194313,
  index: 1,
  ivPrefix: "aa11223344556677",
}
const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
const bytes = Uint8Array.from([0, 255, 1, 2, 3, 4, 5, 6, 7])
const options = {
  name: "AES-GCM",
  iv: Buffer.from("aa1122334455667700000001", "hex"),
  additionalData: new TextEncoder().encode('["serotine-file-v1","11111111-2222-4333-8444-555555555555",4194313,2,1]'),
}
const metadata = JSON.stringify(upload)
test("Rust opens an existing WebCrypto final part and rejects a changed upload binding", async () => {
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(options, key, bytes))
  const opened = await client.fileCipher(key, encrypted, metadata, false)
  assert.deepEqual(new Uint8Array(opened), bytes)
  for (const change of [{ id: crypto.randomUUID() }, { index: 0 }, { size: upload.size - 1 }, { chunks: 3 }, { ivPrefix: "bb11223344556677" }]) {
    await assert.rejects(client.fileCipher(key, encrypted, JSON.stringify({ ...upload, ...change }), false))
  }
  encrypted[0] ^= 1
  await assert.rejects(client.fileCipher(key, encrypted, metadata, false))
})
test("the deployed attachment cipher opens a Rust final part", async () => {
  const fresh = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"])
  const encrypted = await client.fileCipher(fresh, bytes, metadata, true)
  assert.equal(encrypted.byteLength, 25)
  assert.deepEqual(new Uint8Array(await crypto.subtle.decrypt(options, fresh, encrypted)), bytes)
  await assert.rejects(client.fileCipher(fresh, bytes.subarray(2), metadata, true))
})
