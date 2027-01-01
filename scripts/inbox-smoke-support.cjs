// Commands that live in a menu of the messenger, for every browser check that needs one.
// Each helper opens the menu and picks the command the way a person would.
const choose = async (page, trigger, name, { tap = false } = {}) => {
  const press = tap ? 'tap' : 'click'
  await trigger[press]()
  await page.getByRole('menuitem', { name, exact: true })[press]()
}

const account = page => page.getByRole('button', { name: 'Account and settings', exact: true })

/** "Account and settings": profile, notifications, backups, plugins, palettes. */
const chooseFromAccount = (page, name, options) => choose(page, account(page), name, options)

/** Light, Dark or System, in the same menu. It stays open to compare them, so close it here. */
const chooseAppearance = async (page, name) => {
  await account(page).click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('menu').waitFor({ state: 'hidden' })
}

/** "Start a chat": add a contact, create a group, invite a friend. */
const chooseFromStart = (page, name, options) => choose(page, page.getByRole('button', { name: 'Start a chat', exact: true }), name, options)

/** The "more" menu in the header of the open conversation. */
const chooseFromConversation = (page, name, options) => choose(page, page.locator('main header').getByRole('button', { name: /^(Options for |Conversation options$)/ }), name, options)

/** A chat's own menu in the list: the button under the pointer, or a long press on a phone. */
const chooseFromRow = async (page, row, name, { touch = false } = {}) => {
  if (touch) {
    // Hold the chat where it ends up, not where it was while the inbox was still filling.
    await page.waitForLoadState('networkidle')
    const box = await row.boundingBox()
    const finger = await page.context().newCDPSession(page)
    await finger.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
    await page.getByRole('menu').waitFor()
    await finger.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await finger.detach()
  } else await row.getByRole('button', { name: /^Options for / }).click()
  await page.getByRole('menuitem', { name, exact: true })[touch ? 'tap' : 'click']()
}

module.exports = { chooseAppearance, chooseFromAccount, chooseFromConversation, chooseFromRow, chooseFromStart }
