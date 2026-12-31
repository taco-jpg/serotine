// Experimental adapter; qualify and pin these dependencies directly before app integration.
import { argon2idAsync } from '@noble/hashes/argon2.js'
import { gcmsiv } from '@noble/ciphers/aes.js'
export const nobleBackupProvider=Object.freeze({
  derive:(pw,salt,params)=>argon2idAsync(pw,salt,params),
  encrypt:(key,nonce,plain,aad)=>gcmsiv(key,nonce,aad).encrypt(plain),
  decrypt:(key,nonce,ct,aad)=>gcmsiv(key,nonce,aad).decrypt(ct),
})
