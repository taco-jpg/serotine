import { shortAddress } from "./identity"
import { PUBLIC_KEY_PATTERN } from "./protocol"
import { parseMessageFormatting } from "./message-format"

export interface MentionDisplayPart { text: string; publicKey?: string }
export type MentionDisplayName = (publicKey: string) => string

/** Resolve only address tokens backed by recipient metadata, using this viewer's labels. */
export function partitionMentionText(text: string, mentions: readonly string[] = [], displayName?: MentionDisplayName): MentionDisplayPart[] {
  if (!displayName || !mentions.length) return [{ text }]
  const recipients = new Map<string, string | null>()
  for (const key of mentions) {
    if (typeof key !== "string" || !PUBLIC_KEY_PATTERN.test(key.toLowerCase())) continue
    const publicKey = key.toLowerCase()
    const short = shortAddress(publicKey)
    for (const token of [`@${publicKey}`, `@${short}`, `@${short.replace("…", "...")}`]) {
      // Older messages used shortened addresses; a collision cannot identify a person.
      recipients.set(token, recipients.has(token) && recipients.get(token) !== publicKey ? null : publicKey)
    }
  }
  if (!recipients.size) return [{ text }]

  const parts: MentionDisplayPart[] = []
  // Reuse the received-message grammar so code and math keep their original source.
  const pattern = /https?:\/\/[^\s<>"`]+|(@(?:04[0-9a-f]{128}|04[0-9a-f]{6}(?:…|\.{3})[0-9a-f]{6}))/gi
  let start = 0
  let offset = 0
  for (const part of parseMessageFormatting(text)) {
    if (part.kind === "text") for (const match of part.text.matchAll(pattern)) {
      if (!match[1]) continue
      const index = offset + match.index!
      const end = index + match[0].length
      if (index > 0 && !/[\s()[\]{}'"“”‘’,!?:;]/.test(text[index - 1])) continue
      if (end < text.length && !/[\s.,!?;:(){}[\]'"“”‘’]/.test(text[end])) continue
      const publicKey = recipients.get(match[0].toLowerCase())
      if (!publicKey) continue
      const label = displayName(publicKey)
      if (!label) continue
      if (index > start) parts.push({ text: text.slice(start, index) })
      parts.push({ text: `@${label}`, publicKey })
      start = end
    }
    offset += part.source.length
  }
  if (start < text.length || !parts.length) parts.push({ text: text.slice(start) })
  return parts
}

/** For local plain-text summaries only; never use display labels in outgoing content. */
export function formatMentionText(text: string, mentions: readonly string[] = [], displayName?: MentionDisplayName): string {
  return partitionMentionText(text, mentions, displayName).map(part => part.text).join("")
}

/** The mentions an edited text still carries. */
export function keptMentions(text: string, mentions?: readonly string[]): string[] | undefined {
  const kept = mentions?.filter(pub => formatMentionText(text, [pub], () => "\u0000") !== text)
  return kept?.length ? kept : undefined
}

/** A stored text holds short addresses. Shows names while it is edited, and puts the addresses back after. */
export function editableMentions(text: string, mentions: readonly string[] = [], displayName?: MentionDisplayName) {
  const names = new Map<string, string>()
  const stored = partitionMentionText(text, mentions, shortAddress), shown = partitionMentionText(text, mentions, displayName)
  if (stored.length === shown.length) shown.forEach((part, index) => { if (part.publicKey && part.text !== stored[index].text) names.set(part.text, stored[index].text) })
  const longest = [...names].sort((left, right) => right[0].length - left[0].length)
  const restore = (edited: string) => longest.reduce((result, [name, address]) => result.replace(new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "gu"), () => address), edited)
  const named = shown.map(part => part.text).join("")
  // Two people with one name, or a name that was also typed as plain words, could not be told apart afterwards.
  if (restore(named) !== stored.map(part => part.text).join("")) return { text, restore: (edited: string) => edited }
  return { text: named, restore }
}
