import type { D1DatabaseBinding } from "./db"

const initialized = new WeakSet<D1DatabaseBinding>()

export async function ensurePeerKeys(db: D1DatabaseBinding) {
  if (initialized.has(db)) return
  await db.prepare(`CREATE TABLE IF NOT EXISTS PeerEncryptionKey (
    address TEXT PRIMARY KEY,
    kem TEXT NOT NULL,
    verification TEXT NOT NULL,
    binding TEXT NOT NULL
  )`).run()
  await db.prepare("SELECT address, kem, verification, binding FROM PeerEncryptionKey LIMIT 0").all()
  initialized.add(db)
}
