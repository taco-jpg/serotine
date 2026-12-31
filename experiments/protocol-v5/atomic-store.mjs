// Experimental SQLite transaction substrate, no production schema or network path.
// Inputs called 'verified' MUST come from signature/certificate verification and
// operation-specific authorization outside this module. Not a complete auth layer.
import { DatabaseSync } from 'node:sqlite'
const uid = x => typeof x === 'string' && /^s5:[0-9a-f]{128}$/.test(x)
const id = x => typeof x === 'string' && /^[0-9a-f]{128}$/.test(x)
const token = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
const integer = x => Number.isSafeInteger(x) && x >= 0
const blob = (x, max) => x instanceof Uint8Array && x.length > 0 && x.length <= max
const bad = () => new Error('Invalid or conflicting experimental state')
export function openAtomicStore(path = ':memory:') {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS devices(uid TEXT, device TEXT, epoch INTEGER NOT NULL, expires INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,device));
    CREATE TABLE IF NOT EXISTS nonces(uid TEXT, device TEXT, nonce TEXT, expires INTEGER NOT NULL, PRIMARY KEY(uid,device,nonce));
    CREATE TABLE IF NOT EXISTS prekeys(uid TEXT, device TEXT, prekey TEXT, bundle BLOB NOT NULL, expires INTEGER NOT NULL, consumed INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(uid,device,prekey), FOREIGN KEY(uid,device) REFERENCES devices(uid,device));
    CREATE TABLE IF NOT EXISTS sessions(session TEXT PRIMARY KEY, version INTEGER NOT NULL, sealed BLOB NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox(session TEXT, message TEXT, packet BLOB NOT NULL, acknowledged INTEGER NOT NULL DEFAULT 0, PRIMARY KEY(session,message), FOREIGN KEY(session) REFERENCES sessions(session));
    CREATE TABLE IF NOT EXISTS inbound(session TEXT, message TEXT, record BLOB NOT NULL, PRIMARY KEY(session,message), FOREIGN KEY(session) REFERENCES sessions(session));`)
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const result = fn(); db.exec('COMMIT'); return result }
    catch (e) { db.exec('ROLLBACK'); throw e }
  }
  const active = (owner,device,now) => db.prepare('SELECT epoch FROM devices WHERE uid=? AND device=? AND revoked=0 AND expires>?').get(owner,device,now)
  function authorize(verified, now) {
    if (!verified || !uid(verified.uid) || !id(verified.device) || !integer(verified.epoch) || verified.epoch < 1 || !token(verified.nonce) || !integer(verified.timestamp) || !integer(now) || Math.abs(now-verified.timestamp)>60000) throw bad()
    if (active(verified.uid,verified.device,now)?.epoch !== verified.epoch) throw bad()
    // Nonces are consumed inside the same transaction as the effect. A cleanup
    // job may delete only records past their entire acceptance window.
    db.prepare('INSERT INTO nonces VALUES (?,?,?,?)').run(verified.uid,verified.device,verified.nonce,verified.timestamp+60001)
  }
  function updateState(session, expected, sealed) {
    if (!id(session) || !integer(expected) || expected>=Number.MAX_SAFE_INTEGER || !blob(sealed,1048576)) throw bad()
    const result = db.prepare('UPDATE sessions SET version=version+1,sealed=? WHERE session=? AND version=?').run(sealed,session,expected)
    if (result.changes !== 1) throw bad()
  }
  return Object.freeze({
    // Externally verified root certification required. Revocation is permanent
    // for a device ID; use a genuinely new device key for recovery.
    registerVerifiedDevice(owner,device,epoch,expires,now) {
      if (!uid(owner)||!id(device)||!integer(epoch)||epoch<1||!integer(expires)||!integer(now)||expires<=now) throw bad()
      return tx(()=>{
        const old=db.prepare('SELECT epoch,expires,revoked FROM devices WHERE uid=? AND device=?').get(owner,device)
        if (!old) db.prepare('INSERT INTO devices(uid,device,epoch,expires) VALUES (?,?,?,?)').run(owner,device,epoch,expires)
        else if (old.revoked || epoch<old.epoch || (epoch===old.epoch && expires!==old.expires)) throw bad()
        else if(epoch>old.epoch) {
          db.prepare('UPDATE devices SET epoch=?,expires=? WHERE uid=? AND device=?').run(epoch,expires,owner,device)
          db.prepare('UPDATE prekeys SET consumed=1 WHERE uid=? AND device=?').run(owner,device)
        }
      })
    },
    revokeVerifiedDevice(owner,device) {
      if(!uid(owner)||!id(device)) throw bad()
      return tx(()=>{
        if(db.prepare('UPDATE devices SET revoked=1 WHERE uid=? AND device=?').run(owner,device).changes!==1) throw bad()
        db.prepare('UPDATE prekeys SET consumed=1 WHERE uid=? AND device=?').run(owner,device)
      })
    },
    // Bundle is already checked and signed; only its PUBLIC bytes are stored.
    publishVerifiedPrekey(verified,prekey,bundle,expires,now) {
      if(!id(prekey)||!blob(bundle,65536)||!integer(expires)||expires<=now||expires-now>30*86400000) throw bad()
      return tx(()=>{
        authorize(verified,now)
        const count=db.prepare('SELECT count(*) AS n FROM prekeys WHERE uid=? AND device=? AND consumed=0 AND expires>?').get(verified.uid,verified.device,now).n
        if(count>=128) throw bad()
        db.prepare('INSERT INTO prekeys(uid,device,prekey,bundle,expires) VALUES (?,?,?,?,?)').run(verified.uid,verified.device,prekey,bundle,expires)
      })
    },
    // Requester is externally authorized to contact target. No fallback key,
    // no reissue on retry, no secret keys at relay. Endpoint must rate-limit.
    claimVerifiedPrekey(verified,target,device,now) {
      if(!uid(target)||!id(device)||!integer(now)) throw bad()
      return tx(()=>{
        authorize(verified,now)
        if(!active(target,device,now)) throw bad()
        const row=db.prepare('SELECT prekey,bundle FROM prekeys WHERE uid=? AND device=? AND consumed=0 AND expires>? ORDER BY expires,prekey LIMIT 1').get(target,device,now)
        if(!row) throw bad()
        if(db.prepare('UPDATE prekeys SET consumed=1 WHERE uid=? AND device=? AND prekey=? AND consumed=0').run(target,device,row.prekey).changes!==1) throw bad()
        return {prekey:row.prekey,bundle:Uint8Array.from(row.bundle)}
      })
    },
    // Local-only state substrate. The caller encrypts and authenticates the
    // snapshot and record, binding session/version to prevent substitution.
    // Whole-file rollback remains out of scope; never expose this DB as relay.
    createSession(session,sealed) {
      if(!id(session)||!blob(sealed,1048576)) throw bad()
      db.prepare('INSERT INTO sessions VALUES (?,0,?)').run(session,sealed)
    },
    readSession(session) {
      if(!id(session)) throw bad()
      const row=db.prepare('SELECT version,sealed FROM sessions WHERE session=?').get(session)
      return row && {version:row.version,sealed:Uint8Array.from(row.sealed)}
    },
    commitOutbound(session,expected,sealed,message,packet) {
      if(!token(message)||!blob(packet,262144)) throw bad()
      return tx(()=>{updateState(session,expected,sealed);db.prepare('INSERT INTO outbox(session,message,packet) VALUES (?,?,?)').run(session,message,packet)})
    },
    commitInbound(session,expected,sealed,message,record) {
      if(!token(message)||!blob(record,262144)) throw bad()
      return tx(()=>{updateState(session,expected,sealed);db.prepare('INSERT INTO inbound VALUES (?,?,?)').run(session,message,record)})
    },
    readInbound(session,message) {
      if(!id(session)||!token(message)) throw bad()
      const row=db.prepare('SELECT record FROM inbound WHERE session=? AND message=?').get(session,message)
      return row ? Uint8Array.from(row.record) : null
    },
    pending(session) {
      if(!id(session)) throw bad()
      return db.prepare('SELECT message,packet FROM outbox WHERE session=? AND acknowledged=0 ORDER BY rowid').all(session).map(r=>({message:r.message,packet:Uint8Array.from(r.packet)}))
    },
    // A validated delivery receipt is required from the caller.
    acknowledgeVerified(session,message) {
      if(!id(session)||!token(message)) throw bad()
      db.prepare("UPDATE outbox SET acknowledged=1,packet=X'' WHERE session=? AND message=?").run(session,message)
    },
    close(){db.close()},
  })
}
