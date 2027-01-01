"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { FileTile } from "@/components/ui/file-tile"
import { Backpack, Pencil, Plus, Trash2 } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { attachmentFileLimit, attachmentPreviewKind, formatFileSize } from "@/lib/attachments"
import { bankCapacityBytes, BANK_MAX_FILES, deleteBankFile, estimateBankStorage, getBankFile, listBankFiles, renameBankFile, saveBankFiles, subscribeToFileBank, type BankFile } from "@/lib/file-bank"
import { focusAfterPicker } from "./tool-menu"

interface FileBankPickerProps {
  owner: string
  disabled?: boolean
  onSelectFile: (file: File) => Promise<void>
}

function BankThumbnail({ owner, entry }: { owner: string; entry: BankFile }) {
  const [preview, setPreview] = useState<{ id: string; url: string } | null>(null)
  const [failed, setFailed] = useState(false)
  const container = useRef<HTMLDivElement>(null)
  const kind = attachmentPreviewKind(entry.mime)
  useEffect(() => {
    setFailed(false)
    // Listing a full Backpack must not load gigabytes of media. Only load small
    // visible previews; selecting a larger file still opens the original file.
    if ((kind !== "image" && kind !== "video") || entry.size > 8 * 1024 * 1024 || !container.current) return
    let stopped = false, visible = false, request = 0, objectUrl = ""
    const release = () => { if (objectUrl) URL.revokeObjectURL(objectUrl); objectUrl = "" }
    const show = (next: boolean) => {
      if (next === visible) return
      visible = next
      const attempt = ++request
      if (!next) { release(); setPreview(null); return }
      void getBankFile(owner, entry.id).then(file => {
        if (stopped || attempt !== request) return
        objectUrl = URL.createObjectURL(file)
        setPreview({ id: entry.id, url: objectUrl })
      }).catch(() => { if (!stopped && attempt === request) setFailed(true) })
    }
    const observer = typeof IntersectionObserver !== "undefined"
      ? new IntersectionObserver(changes => show(changes.some(change => change.isIntersecting))) : undefined
    if (observer) observer.observe(container.current)
    else show(true)
    return () => { stopped = true; request++; observer?.disconnect(); release() }
  }, [owner, entry.id, entry.size, kind])
  const url = preview?.id === entry.id ? preview.url : ""
  return <div ref={container} className="tile-picture">
    {url && !failed && kind === "image" ? <img src={url} alt="" loading="lazy" onError={() => setFailed(true)} />
      : url && !failed && kind === "video" ? <video src={url} muted playsInline preload="metadata" aria-label={`Video preview: ${entry.name}`} onError={() => setFailed(true)} />
        : <FileTile name={entry.name} />}
  </div>
}

// Key the complete state and async lifecycle by identity; old blobs never flash after a switch.
export function FileBankPicker(props: FileBankPickerProps) {
  return <ScopedFileBankPicker key={props.owner} {...props} />
}

function ScopedFileBankPicker({ owner, disabled = false, onSelectFile }: FileBankPickerProps) {
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<BankFile[]>([])
  const [availableBytes, setAvailableBytes] = useState<number | undefined>(undefined)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [query, setQuery] = useState("")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [editing, setEditing] = useState<BankFile | null>(null)
  const [name, setName] = useState("")
  const upload = useRef<HTMLInputElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const mounted = useRef(false)
  const openRef = useRef(false)
  const disabledRef = useRef(disabled)
  const busyRef = useRef(false)
  const loadId = useRef(0)
  const session = useRef(0)
  disabledRef.current = disabled

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; session.current++; loadId.current++ }
  }, [])

  const refresh = useCallback(async () => {
    if (!mounted.current || !openRef.current) return
    const attempt = ++loadId.current
    setLoading(true)
    try {
      const [saved, available] = await Promise.all([listBankFiles(owner), estimateBankStorage()])
      if (mounted.current && openRef.current && loadId.current === attempt) { setEntries(saved); setAvailableBytes(available); setError("") }
    } catch (cause) {
      if (mounted.current && openRef.current && loadId.current === attempt) setError(cause instanceof Error ? cause.message : "Unable to load saved files.")
    } finally {
      if (mounted.current && openRef.current && loadId.current === attempt) setLoading(false)
    }
  }, [owner])

  useEffect(() => {
    if (!open) return
    void refresh()
    return subscribeToFileBank(owner, () => { void refresh() })
  }, [open, owner, refresh])

  function changeOpen(next: boolean) {
    if (next && disabledRef.current) return
    openRef.current = next
    session.current++
    loadId.current++
    setOpen(next)
    setError("")
    setNotice("")
    setEditing(null)
    if (!next) { setEntries([]); setAvailableBytes(undefined); setQuery(""); setLoading(false) }
  }

  async function run(action: (current: () => boolean) => Promise<void>) {
    if (disabledRef.current || busyRef.current || !openRef.current) return
    const attempt = session.current
    const current = () => mounted.current && openRef.current && session.current === attempt
    busyRef.current = true
    setBusy(true)
    setError("")
    setNotice("")
    try { await action(current) }
    catch (cause) { if (current()) setError(cause instanceof Error ? cause.message : "Unable to update saved files.") }
    finally { busyRef.current = false; if (mounted.current) setBusy(false) }
  }

  function addFiles(files: File[]) {
    if (!files.length) return
    void run(async current => {
      await saveBankFiles(owner, files)
      if (current()) { await refresh(); if (current()) setNotice(`${files.length === 1 ? "File" : `${files.length} files`} saved to Backpack.`) }
    })
  }

  function choose(entry: BankFile) {
    void run(async current => {
      const file = await getBankFile(owner, entry.id)
      if (!current() || disabledRef.current) return
      await onSelectFile(file)
      if (current()) changeOpen(false)
    })
  }

  const unavailable = disabled || busy
  const filtered = entries.filter(entry => entry.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()))
  const bytes = entries.reduce((total, entry) => total + entry.size, 0)
  return <Dialog open={open} onOpenChange={changeOpen}>
    <DialogTrigger asChild><button ref={trigger} type="button" className="tool" disabled={unavailable || !owner} aria-label="Open Backpack"><Backpack aria-hidden="true" /><span>Backpack</span></button></DialogTrigger>
    <DialogContent className="max-w-2xl" onCloseAutoFocus={event => focusAfterPicker(event, trigger.current)}>
      <DialogHeader>
        <DialogTitle>Backpack</DialogTitle>
        <DialogDescription>Files and GIFs to reuse. Choose one to attach it.</DialogDescription>
      </DialogHeader>
      <div className="field-row">
        <Input type="search" aria-label="Search saved files" placeholder="Search saved files…" value={query} onChange={event => setQuery(event.target.value)} />
        <Button type="button" variant="secondary" disabled={unavailable} onClick={() => upload.current?.click()}><Plus aria-hidden="true" />Add files</Button>
        <input ref={upload} type="file" multiple className="hidden" aria-label="Add files to Backpack" disabled={unavailable} onChange={event => { addFiles(Array.from(event.target.files || [])); event.target.value = "" }} />
      </div>
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2"><p>{error}</p><Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => void refresh()}>Reload files</Button></div>}
      {editing && <form className="field" onSubmit={event => {
        event.preventDefault()
        void run(async current => { await renameBankFile(owner, editing.id, name); if (current()) { setEditing(null); await refresh() } })
      }}>
        <label className="truncate text-xs font-medium" htmlFor="file-bank-rename">Rename {editing.name}</label>
        <div className="field-row">
          <Input id="file-bank-rename" autoFocus maxLength={160} value={name} disabled={unavailable} onChange={event => setName(event.target.value)} />
          <Button type="submit" disabled={unavailable || !name.trim()}>Save name</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={() => setEditing(null)}>Cancel</Button>
        </div>
      </form>}
      <div className="picks">
        {loading && !entries.length ? <p role="status" className="picks-empty">Loading saved files…</p>
          : !filtered.length ? <p className="picks-empty">{query.trim() ? "No saved files match your search." : "Your Backpack is empty. Add a GIF, image, video, or file to get started."}</p>
            : <ul className="tiles">{filtered.map(entry => <li key={entry.id}>
              <button type="button" className="tile" disabled={unavailable} aria-label={`Choose ${entry.name}`} onClick={() => choose(entry)}>
                <BankThumbnail owner={owner} entry={entry} />
                <span className="tile-name" title={entry.name}>{entry.name}</span>
                <span className="tile-note">{formatFileSize(entry.size)}{entry.mime === "image/gif" ? " · GIF" : entry.mime.startsWith("video/") ? " · Video" : ""}</span>
              </button>
              <div className="tile-actions">
                <button type="button" disabled={unavailable} aria-label={`Rename ${entry.name}`} title="Rename saved file" onClick={() => { setEditing(entry); setName(entry.name) }}><Pencil aria-hidden="true" /></button>
                <button type="button" disabled={unavailable} aria-label={`Remove ${entry.name} from Backpack`} title="Remove from Backpack" onClick={() => void run(async current => {
                  await deleteBankFile(owner, entry.id)
                  if (current()) { if (editing?.id === entry.id) setEditing(null); await refresh(); if (current()) setNotice("Removed from Backpack. Sent messages are unchanged.") }
                })}><Trash2 aria-hidden="true" /></button>
              </div>
            </li>)}</ul>}
      </div>
      <div>
        {(busy || notice) && <p role="status" className="help !text-foreground">{busy ? "Working…" : notice}</p>}
        <p className="help">{entries.length}/{BANK_MAX_FILES} files · {formatFileSize(bytes)} / {formatFileSize(bankCapacityBytes())} · up to {formatFileSize(attachmentFileLimit())} per file{availableBytes !== undefined ? ` · about ${formatFileSize(availableBytes)} available to this site` : ""}</p>
        <p className="help">Saved in this browser for this identity; not included in backups. Available space depends on your browser.</p>
      </div>
    </DialogContent>
  </Dialog>
}
