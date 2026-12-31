// SIP-4: fixed, local-only artwork. No identity, message count or message data
// reaches the browser chrome, and no unread-dependent asset request is made.
export const CHAT_TAB_TITLE = "Serotine | Secure Communication"
const UNREAD_TAB_TITLE = "• " + CHAT_TAB_TITLE
const MARK = '<rect x="0.5" y="0.5" width="31" height="31" rx="7" fill="#20242a" stroke="#e9eef3"/><path fill="#ffffff" transform="translate(3 8) scale(.54)" d="M1 2c8 1 15 4 20 10l.5-5 2.5 2 2.5-2 .5 5C32 6 39 3 47 2c-4 4-6 9-6 15-5-2-9 0-10 5-3-1-5 2-7 7-2-5-4-8-7-7-1-5-5-7-10-5C7 11 5 6 1 2Z"/>'
const DOT = '<circle cx="25" cy="7" r="5" fill="#dc2626" stroke="#ffffff" stroke-width="1.5"/>'
const icon = (unread: boolean) => "data:image/svg+xml," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">' + MARK + (unread ? DOT : "") + "</svg>")
const NORMAL_ICON = icon(false)
const UNREAD_ICON = icon(true)

function setIcon(unread: boolean) {
  const link = document.querySelector<HTMLLinkElement>('link[rel="icon"][data-serotine-tab-icon], link[rel="icon"][href="/serotine-icon.svg"]')
  if (!link) return
  if (!link.hasAttribute("data-serotine-tab-icon")) link.setAttribute("data-serotine-tab-icon", "")
  const href = unread ? UNREAD_ICON : NORMAL_ICON
  if (link.getAttribute("href") !== href) link.setAttribute("href", href)
}

export function setTabUnread(unread: boolean) {
  setIcon(unread)
  const title = unread ? UNREAD_TAB_TITLE : CHAT_TAB_TITLE
  if (document.title !== title) document.title = title
}

// Never overwrite a different route's title during cleanup.
export function clearTabUnread() {
  setIcon(false)
  if (document.title === UNREAD_TAB_TITLE) document.title = CHAT_TAB_TITLE
}
