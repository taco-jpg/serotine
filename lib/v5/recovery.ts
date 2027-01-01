import { v5Build } from "./vault"

export async function recoverV5(open: boolean, password: string, salt: ArrayBuffer, nonce: ArrayBuffer, input: ArrayBuffer) {
  if (!v5Build || password.length < 12 || password.length > 1024) throw new Error("Use the v5 preview and a valid backup password.")
  const src = document.querySelector<HTMLMetaElement>('meta[name="serotine-v5-recovery"]')?.content
  if (!src || !/^\/assets\/recovery-[A-Z0-9]+\.js$/.test(src)) throw new Error("The v5 recovery worker is unavailable.")
  const worker = new Worker(new URL(src, location.href), { type: "module" })
  const pw = new TextEncoder().encode(password)
  try {
    return await new Promise<ArrayBuffer>((resolve, reject) => {
      const fail = () => reject(new Error("Unable to process the v5 backup. Check the file, password and available memory."))
      worker.onerror = fail
      worker.onmessageerror = fail
      worker.onmessage = ({data}) => data instanceof Uint8Array && data.buffer instanceof ArrayBuffer ? resolve(data.buffer) : fail()
      worker.postMessage([open, pw, new Uint8Array(salt), new Uint8Array(nonce), new Uint8Array(input)], [pw.buffer, input])
    })
  } finally {
    if (pw.length) pw.fill(0)
    worker.terminate()
  }
}
