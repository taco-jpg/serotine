// Browser adapter for the pinned noble provider. No live relay integration.
import { ml_dsa87 as ml } from '@noble/post-quantum/ml-dsa.js'
import { slh_dsa_sha2_256s as slh } from '@noble/post-quantum/slh-dsa.js'
import { createPqIdentity, identityUid } from './pq-identity-core.mjs'
const api=createPqIdentity({ml,slh})
export {identityUid}
export const {generateRoot,generateDevice,certifyDevice,verifyDeviceCertificate,signRequest,verifyRequest,signRootRequest,verifyRootRequest}=api
