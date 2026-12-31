// Browser adapter; production use requires pinned-provider vector qualification.
import { ml_kem1024 } from '@noble/post-quantum/ml-kem.js'
export const nobleRatchetKem=Object.freeze({keygen:()=>ml_kem1024.keygen(),encapsulate:pk=>ml_kem1024.encapsulate(pk),decapsulate:(ct,sk)=>ml_kem1024.decapsulate(ct,sk)})
