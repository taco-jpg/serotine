// One-shot worker. Terminating the instance releases its Argon2 memory and
// prevents a large backup from freezing the rest of the messenger.
import { rustClient } from "../lib/rust-client"
const worker = globalThis as unknown as {
  onmessage: (event: MessageEvent<[boolean, Uint8Array, Uint8Array, Uint8Array, Uint8Array]>) => void
  postMessage: (result: Uint8Array | null, transfer?: Transferable[]) => void
}
worker.onmessage = ({ data: [open, password, salt, nonce, input] }) => {
  try {
    const output = rustClient?.v5Backup?.(open, password, salt, nonce, input)
    if (!output) throw new Error("Missing v5 recovery provider")
    worker.postMessage(output, [output.buffer])
  } catch {
    worker.postMessage(null)
  } finally {
    password.fill(0)
    input.fill(0)
  }
}
