/** The entries that hold this browser's identity. They live apart from the code that reads them,
 * so a page can ask whether somebody is at home without loading any cryptography. */
export const IDENTITY_KEYS: readonly string[] = ["serotine_identity_v2", "serotine_identity_public_enc", "serotine_identity_private_enc"]

/** Whether an identity was saved here. It may still need repair; the app checks that when it opens it. */
export function hasSavedIdentity(): boolean {
  try {
    const [saved, publicKey, privateKey] = IDENTITY_KEYS.map(key => localStorage.getItem(key))
    return Boolean(saved || (publicKey && privateKey))
  } catch { return false }
}
