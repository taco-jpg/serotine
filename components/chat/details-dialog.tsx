"use client"

import { useImperativeHandle, useState, type ReactNode, type Ref } from "react"
import { Dialog, DialogContent } from "@/components/ui/dialog"

export type DetailsTab = "settings" | "files" | "links" | "pins"
type Draw = (tab: DetailsTab, setTab: (tab: DetailsTab) => void) => ReactNode
export interface DetailsHandle { show: (tab: DetailsTab) => void; hide: () => void }

/** Keeps its own state, so opening it or changing tabs draws this panel and not the whole chat behind it. */
export function DetailsDialog({ ref, children }: { ref: Ref<DetailsHandle>; children: Draw }) {
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<DetailsTab>("settings")
  useImperativeHandle(ref, () => ({ show: next => { setTab(next); setOpen(true) }, hide: () => setOpen(false) }), [])
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogContent className="details max-h-[90dvh] overflow-y-auto"><Body tab={tab} setTab={setTab}>{children}</Body></DialogContent>
  </Dialog>
}

/** Only mounted while the dialog is open, so a closed one costs the chat nothing. */
function Body({ tab, setTab, children }: { tab: DetailsTab; setTab: (tab: DetailsTab) => void; children: Draw }) {
  return <>{children(tab, setTab)}</>
}
