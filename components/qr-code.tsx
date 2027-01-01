"use client"

import { useEffect, useState } from "react"
import { Download, Loader2 } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"

/** The PNG encodes value verbatim; generation never contacts a QR service. */
export function QrCodeCard({ value, title = "Contact QR code", caption = "This QR code contains the full public address. Scan it in Serotine to add the contact.", downloadName = "serotine-contact-qr.png" }: { value: string; title?: string; caption?: string; downloadName?: string }) {
  const [result, setResult] = useState<{ value: string; url: string } | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    let active = true
    void import("qrcode").then(({ default: qr }) => qr.toDataURL(value, {
      errorCorrectionLevel: "M", margin: 4, width: 600,
      color: { dark: "#000000ff", light: "#ffffffff" },
    })).then(url => { if (active) { setResult({ value, url }); setFailure(null) } })
      .catch(() => { if (active) setFailure(value) })
    return () => { active = false }
  }, [value])
  const url = result?.value === value ? result.url : null
  return <div className="qr">
    {url ? <img src={url} alt={title} width={208} height={208} />
      : failure === value ? <p role="alert">The QR code could not be created. The address itself still works.</p>
        : <div role="status" className="help flex h-52 items-center gap-2"><Loader2 className="size-4 animate-spin" />Creating QR code…</div>}
    <p className="help">{caption}</p>
    {url && <Button asChild type="button" variant="secondary" size="sm"><a href={url} download={downloadName}><Download />Save QR image</a></Button>}
  </div>
}
