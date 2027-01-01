const { test } = require('node:test')
const assert = require('node:assert/strict')
const corrupt = s => (s[0] === '0' ? '1' : '0') + s.slice(1)

test('dual-root identity binds independent device and signed request; rejects substitutions', async () => {
  const p = await import('../experiments/protocol-v5/pq-identity.mjs')
  const root = await p.generateRoot(), device = await p.generateDevice(), now = Date.now()
  try {
    assert.equal(await p.identityUid(root.publicKeys), root.uid)
    const cert = await p.certifyDevice(root, device, 1, now, now + 60000)
    assert.equal(await p.verifyDeviceCertificate(root.uid, root.publicKeys, cert, now), true)
    for (const field of ['mlSignature', 'slhSignature', 'publicKey', 'device']) {
      assert.equal(await p.verifyDeviceCertificate(root.uid, root.publicKeys, { ...cert, [field]: corrupt(cert[field]) }, now), false)
    }
    assert.equal(await p.verifyDeviceCertificate(root.uid, root.publicKeys, { ...cert, epoch: 2 }, now), false)
    assert.equal(await p.verifyDeviceCertificate(root.uid, root.publicKeys, cert, now + 60000), false)
    assert.equal(await p.verifyDeviceCertificate('s5:'+'0'.repeat(128), root.publicKeys, cert, now), false)
    const data = Uint8Array.of(1,2,3), proof = await p.signRequest(device, cert, 'event:send', data, now)
    assert.equal(await p.verifyRequest(cert, proof, 'event:send', data, now), true)
    assert.equal(await p.verifyRequest(cert, proof, 'identity:retire', data, now), false)
    assert.equal(await p.verifyRequest(cert, proof, 'event:send', Uint8Array.of(1,2,4), now), false)
    for (const field of ['signature','nonce','payloadHash']) assert.equal(await p.verifyRequest(cert, { ...proof, [field]: corrupt(proof[field]) }, 'event:send', data, now), false)
    assert.equal(await p.verifyRequest(cert, proof, 'event:send', data, now-60001), false)
  } finally { root.mlSecret.fill(0); root.slhSecret.fill(0); device.secretKey.fill(0) }
})
