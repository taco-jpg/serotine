/* Private browser I/O for the Rust supervisor. JSON lines on inherited pipes only. */
const { createInterface } = require('node:readline')
const { launch } = require('./runtime.cjs')
const reply = value => process.stdout.write(JSON.stringify(value) + '\n')

async function main() {
  let controller
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity, terminal: false })
  try {
    for await (const line of lines) {
      if (line.length > 256 * 1024) throw Error()
      const command = JSON.parse(line)
      if (!controller) {
        if (command.op !== 'open' || typeof command.provision !== 'boolean'
          || (command.provision && process.env.SEROTINE_BOT_ALLOW_PROVISION !== 'yes')) throw Error()
        const opened = await launch(command)
        if (command.provision) {
          reply({ ok: true, value: opened.provisioned })
          return
        }
        controller = opened
        reply({ ok: true, value: {} })
      } else if (command.op === 'close') {
        const current = controller
        controller = null
        await current.close()
        reply({ ok: true, value: {} })
        return
      } else {
        try {
          if (command.op === 'tick') await controller.tick()
          else if (command.op === 'call') {
            const value = await controller.call(command.name, command.args)
            reply({ ok: true, value })
            continue
          } else throw Error()
          reply({ ok: true, value: {} })
        } catch { reply({ ok: false }) }
      }
    }
  } finally {
    lines.close()
    process.stdin.destroy()
    if (controller) await controller.close()
  }
}
main().catch(() => { process.exitCode = 1 })
