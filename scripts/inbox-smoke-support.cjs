// Commands that live in a menu of the messenger, for every browser check that needs one.
// Each helper opens the menu and picks the command the way a person would.
const choose = async (page, trigger, name, { tap = false } = {}) => {
  const press = tap ? 'tap' : 'click'
  await trigger[press]()
  await page.getByRole('menuitem', { name, exact: true })[press]()
}

/** "Account and settings": profile, notifications, backups, plugins, appearance. */
const chooseFromAccount = (page, name, options) => choose(page, page.getByRole('button', { name: 'Account and settings', exact: true }), name, options)

/** "Start a chat": add a contact, create a group, invite a friend. */
const chooseFromStart = (page, name, options) => choose(page, page.getByRole('button', { name: 'Start a chat', exact: true }), name, options)

/** The "more" menu in the header of the open conversation. */
const chooseFromConversation = (page, name, options) => choose(page, page.locator('main header').getByRole('button', { name: /^(Options for |Conversation options$)/ }), name, options)

module.exports = { chooseFromAccount, chooseFromConversation, chooseFromStart }
