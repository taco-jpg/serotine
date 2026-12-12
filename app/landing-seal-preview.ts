// Illustration only: a deterministic scramble that stands in for ciphertext on
// the landing page. It is not encryption, uses no key, and never leaves the page.
export const MAX_SEAL_INPUT = 280
export const DEFAULT_SEAL_TEXT = "Tell me when you get there."

export function sealPreview(text: string): string {
  const input = String(text ?? "").slice(0, MAX_SEAL_INPUT)
  // Roughly the payload plus an authentication tag, capped so the block stays short.
  const bytes = Math.min(96, input.length + 16)
  let hash = 0x811c9dc5
  for (const character of input) {
    hash ^= character.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  let hex = ""
  for (let index = 0; index < bytes; index++) {
    hash ^= index + 0x9e37
    hash = Math.imul(hash, 0x01000193) >>> 0
    hash ^= hash >>> 13
    hex += ((hash >>> 8) & 0xff).toString(16).padStart(2, "0")
  }
  return (hex.match(/.{1,4}/g) ?? []).join(" ")
}
