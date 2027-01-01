// Never embed a witness private key or accept a key list from the relay.
import { ECDH } from "node:crypto"
export const migration = process.env.SEROTINE_V5_MIGRATION === "1"
export const preview = migration || process.env.SEROTINE_V5_PREVIEW === "1"
export const witnesses = preview && process.env.SEROTINE_V5_WITNESS_KEYS
  ? process.env.SEROTINE_V5_WITNESS_KEYS.split(",").map(key => key.trim()) : []
if (witnesses.length && (witnesses.length < 2 || witnesses.length > 8 || new Set(witnesses).size !== witnesses.length
  || witnesses.some(key => !/^04[0-9a-f]{128}$/.test(key)))) throw new Error("Supply two to eight distinct P-256 witness public keys.")
if (migration) {
  if (!witnesses.length) throw new Error("V5 migration requires independent witness public keys.")
  for (const key of witnesses) ECDH.convertKey(key, "prime256v1", "hex", "hex", "uncompressed")
}
export const previewDefines = {
  __SEROTINE_V5_WITNESS_KEYS__: JSON.stringify(witnesses),
  __SEROTINE_V5_PREVIEW__: JSON.stringify(preview),
  __SEROTINE_V5_MIGRATION__: JSON.stringify(migration),
}
