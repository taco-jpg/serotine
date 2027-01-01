/** Pinned by the static build. URLs, storage and invite data cannot change it. */
declare const __SEROTINE_PEER_ONLY__: boolean
export const PEER_ONLY = typeof __SEROTINE_PEER_ONLY__ !== "undefined" && __SEROTINE_PEER_ONLY__
export const PEER_LIMITS = "This edition connects two people directly. Groups, community services, relay calls and offline delivery are unavailable."
