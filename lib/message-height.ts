import { messageTime } from "./message-dates"
import type { MessageRecord } from "./messaging-types"

/** Messages one person sent close together share one shape and one time. */
export const inRun = (first: MessageRecord | undefined, second: MessageRecord | undefined) => !!first && !!second
  && first.senderPubKey === second.senderPubKey && !first.private && !second.private
  && !second.replyTo && first.delivery !== "failed" && second.delivery !== "failed"
  && second.timestamp >= first.timestamp && second.timestamp - first.timestamp < 5 * 60_000
  && messageTime(first.timestamp).dayKey === messageTime(second.timestamp).dayKey

/** What a message will take up before it is drawn. The list corrects itself by the difference, so a good
 * guess keeps the text still while somebody scrolls up into messages that were never on screen. */
export function messageHeights(messages: readonly MessageRecord[], view: { width: number; group: boolean; owner: string }): number[] {
  const phone = view.width < 768, font = phone ? 16 : 15, line = phone ? 21 : 20
  const pane = phone ? view.width : view.width - Math.min(344, Math.max(296, view.width * .125 + 176)) - 44
  const room = Math.min(540, pane - 80) - 24
  return messages.map((message, index) => {
    const before = messages[index - 1], continues = inRun(before, message)
    let height = continues ? 2 : 12
    if (!before || messageTime(before.timestamp).dayKey !== messageTime(message.timestamp).dayKey) height += 42
    if (view.group && !continues && message.senderPubKey !== view.owner) height += 20
    if (message.replyTo) height += 51
    if (message.private) return height + 76
    if (message.shared) return height + 120
    if (message.poll) return height + 92 + message.poll.options.length * 38
    if (message.attachment) height += /^(image|video)\//.test(message.attachment.mime) ? 300 : 68
    if (!message.content) return height
    const lines = textLines(message.content, room, font)
    // A long text is guessed a little too tall: the list settles quietly from too much, not from too little.
    return height + 16 + Math.round(lines * line * (lines > 12 ? 1.04 : 1))
  })
}

function textLines(text: string, room: number, font: number) {
  const narrow = font * .47
  let lines = 1, used = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code === 10) { lines++; used = 0; continue }
    used += code < 0x2e80 ? narrow : font
    if (used > room) { lines++; used = code < 0x2e80 ? narrow : font }
  }
  // The time sits after the last word, or under it when it does not fit.
  return used + 66 > room ? lines + 1 : lines
}
