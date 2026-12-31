// Pinned browser-library adapter. Validate exact draft revision before production.
import { ml_kem1024_p384 as kem } from '@noble/post-quantum/hybrid.js'
import { ml_dsa87 as dsa } from '@noble/post-quantum/ml-dsa.js'
export const nobleHandshakeProvider=Object.freeze({
  keygen:()=>kem.keygen(),encapsulate:pk=>kem.encapsulate(pk),decapsulate:(ct,sk)=>kem.decapsulate(ct,sk),
  sign:(data,sk)=>dsa.sign(data,sk),verify:(data,sig,pk)=>dsa.verify(sig,data,pk),destroy:sk=>sk.fill(0),
})
