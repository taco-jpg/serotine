import { createContext } from "react"

// Reuse the layout's filtered counts and the same dialogs from the inbox welcome screen.
export const InboxContext = createContext<{
  count: number
  unread: number
  addContact: () => void
  invite: () => void
} | null>(null)
