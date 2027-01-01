/* eslint-disable no-console */
const { launch } = require('./runtime.cjs')
const { makeServer } = require('./connector.cjs')

async function main() {
  const env = process.env, mode = process.argv[2]
  if (!['provision', 'serve'].includes(mode) || process.argv.length !== 3) throw Error('Use provision or serve.')
  // An operator, not a chat participant, supplies verified owner address and
  // independently authorized OAuth configuration. No runtime identity fallback.
  if (mode === 'provision' && env.SEROTINE_BOT_ALLOW_PROVISION !== 'yes') throw Error('Provisioning must be explicitly enabled.')
  const config = { origin: env.SEROTINE_BOT_RELAY, dir: env.SEROTINE_BOT_PROFILE,
    bot: env.SEROTINE_BOT_ADDRESS, owner: env.SEROTINE_BOT_OWNER_ADDRESS, provision: mode === 'provision' }
  const controller = await launch(config)
  if (mode === 'provision') { console.log(JSON.stringify(controller.provisioned)); return }
  let server, timer, stopping = false, polling = false
  async function stop() {
    if (stopping) return
    stopping = true
    clearInterval(timer)
    server?.closeAllConnections()
    server?.close()
    await controller.close()
  }
  try {
    server = makeServer({ resource: env.SEROTINE_BOT_MCP_URL, issuer: env.SEROTINE_BOT_OAUTH_ISSUER,
      introspectionURL: env.SEROTINE_BOT_INTROSPECTION_URL, ownerSubject: env.SEROTINE_BOT_OWNER_SUBJECT,
      clientId: env.SEROTINE_BOT_INTROSPECTION_CLIENT, clientSecret: env.SEROTINE_BOT_INTROSPECTION_SECRET }, controller)
    // Only a separately configured authenticated HTTPS reverse proxy can
    // expose this loopback listener. Never publish a debug port or browser.
    const port = Number(env.SEROTINE_BOT_PORT || 3411)
    if (!Number.isInteger(port) || port < 1024 || port > 65535) throw Error('Invalid listen port.')
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(port, '127.0.0.1', resolve) })
    timer = setInterval(async () => {
      if (stopping || polling) return
      polling = true
      try { await controller.tick() } catch { /* No content, identities or credentials in logs. Next scheduled poll may recover. */ }
      finally { polling = false }
    }, 5000)
    process.once('SIGINT', () => void stop())
    process.once('SIGTERM', () => void stop())
    console.log('Managed endpoint listening on loopback; no external wake subscription configured.')
  } catch (error) { await stop(); throw error }
}
main().catch(() => { console.error('Managed endpoint failed to start or shut down. Review private service configuration.'); process.exitCode = 1 })
