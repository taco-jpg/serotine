import { memo, type ReactNode } from "react"

/**
 * Draws one message again only when something in `shows` has changed, so typing a letter, opening
 * a menu or scrolling leaves every other message on screen alone. `shows` names all that `children`
 * reads, except what never changes while the conversation is open: setters, refs and its ids.
 */
export const MessageRow = memo(
  function MessageRow({ children }: { shows: readonly unknown[]; children: () => ReactNode }) { return children() },
  (before, after) => before.shows.length === after.shows.length && before.shows.every((value, index) => Object.is(value, after.shows[index])),
)
