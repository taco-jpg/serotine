/* global document, navigator, confirm */
'use strict'
const el = id => document.getElementById(id)
const status = el('status')
let busy = false, publicAddress = ''
async function call(name, args = {}) {
  const response = await fetch('/owner/api', { method: 'POST', credentials: 'same-origin', redirect: 'error', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, args }) })
  if (!response.ok) throw Error('Operation unavailable.')
  return response.json()
}
function button(parent, label, action) {
  const b = document.createElement('button'); b.type = 'button'; b.textContent = label
  b.addEventListener('click', async () => {
    if (busy) return
    busy = true; b.disabled = true; status.textContent = ''
    try { await action() } catch { status.textContent = 'Operation unavailable. Sign in again or refresh and review current permissions.' }
    finally { busy = false; b.disabled = false }
  })
  parent.append(b)
}
function paragraph(parent, text) {
  const p = document.createElement('p'); p.textContent = text; parent.append(p); return p
}
async function refresh() {
  const [identity, conversations, messages] = await Promise.all([call('identity'), call('owner_conversations'), call('owner_list_dms')])
  publicAddress = identity.address; el('identity').textContent = identity.name + '\n' + identity.disclosure + '\n' + identity.address
  el('copy').disabled = false
  const list = el('conversations'); list.replaceChildren()
  if (!conversations.items.length) paragraph(list, 'No requests or conversations.')
  for (const c of conversations.items) {
    const row = document.createElement('section')
    paragraph(row, c.label + '\n' + c.kind + ' · ' + (c.request ? 'request' : c.ready ? 'ready' : c.enabled ? 'awaiting membership or disclosure' : 'not enabled') + '\n' + c.conversation)
    const control = action => async () => {
      if (['approve', 'revoke', 'block', 'leave'].includes(action) && !confirm(action + ' this conversation?')) return
      await call('owner_control', { conversation: c.conversation, action })
      await refresh()
    }
    if (!c.enabled && !c.blocked && !c.muted) button(row, 'Approve', control('approve'))
    if (c.enabled) button(row, 'Revoke', control('revoke'))
    button(row, c.muted ? 'Unmute' : 'Mute', control(c.muted ? 'unmute' : 'mute'))
    if (c.kind === 'direct' && !c.blocked) button(row, 'Block', control('block'))
    if (c.kind === 'group' && !c.request) button(row, 'Leave', control('leave'))
    list.append(row)
  }
  const inbox = el('messages'); inbox.replaceChildren()
  if (!messages.items.length) paragraph(inbox, 'No eligible DMs.')
  for (const item of messages.items) {
    const row = document.createElement('section')
    const content = paragraph(row, 'Direct message · not yet opened')
    button(row, 'Read', async () => {
      const m = await call('owner_read_dm', { ticket: item.ticket })
      // Use textContent only. Never render third-party messages as HTML or links.
      content.textContent = 'From ' + m.senderAddress + '\n' + m.text
    })
    inbox.append(row)
  }
  if (messages.more) paragraph(inbox, 'Showing the 20 newest eligible DMs.')
}
el('refresh').addEventListener('click', () => {
  if (busy) return
  busy = true
  refresh().catch(() => { status.textContent = 'Unable to refresh. Sign in again or check the connection.' }).finally(() => { busy = false })
})
el('copy').addEventListener('click', () => {
  if (publicAddress) navigator.clipboard.writeText(publicAddress).catch(() => { status.textContent = 'Copy the displayed public address manually.' })
})
refresh().catch(() => { status.textContent = 'Owner login or endpoint unavailable.' })
