"use client"

import { useEffect, useRef, useState } from "react"
import { Gif, Loader2, Search } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { fetchGiphyPage, giphyPageUrl, type GiphyGif } from "@/lib/giphy"
import { GiphyAttribution } from "./giphy-attribution"
import { focusAfterPicker } from "./tool-menu"

export function GifPicker({ disabled = false, onSelectGif }: { disabled?: boolean; onSelectGif: (url: string) => void }) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <Dialog open={open} onOpenChange={setOpen}>
    <DialogTrigger asChild><button ref={trigger} type="button" className="tool" disabled={disabled} aria-label="Search GIFs"><Gif aria-hidden="true" /><span>GIFs</span></button></DialogTrigger>
    <DialogContent className="max-w-xl" onCloseAutoFocus={event => focusAfterPicker(event, trigger.current)}>
      <DialogHeader>
        <DialogTitle>Find a GIF</DialogTitle>
        <DialogDescription>Choose a GIF to add to your message, then press Send.</DialogDescription>
      </DialogHeader>
      {/* Closing unmounts search results and aborts in-flight requests. */}
      {open && <GifSearch disabled={disabled} onSelect={url => { if (!disabled) { onSelectGif(url); setOpen(false) } }} />}
    </DialogContent>
  </Dialog>
}

function GifSearch({ disabled, onSelect }: { disabled: boolean; onSelect: (url: string) => void }) {
  const [query, setQuery] = useState("")
  const [search, setSearch] = useState<{ query: string; offset: number; attempt: number } | null>(null)
  const [gifs, setGifs] = useState<GiphyGif[]>([])
  const [nextOffset, setNextOffset] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const requestId = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!search) return
    const controller = new AbortController()
    controllerRef.current = controller
    const attempt = ++requestId.current
    setBusy(true)
    setError("")
    void fetchGiphyPage({ query: search.query, offset: search.offset, signal: controller.signal }).then(page => {
      if (controller.signal.aborted || requestId.current !== attempt) return
      setGifs(previous => search.offset ? [...previous, ...page.gifs] : page.gifs)
      setNextOffset(page.nextOffset)
    }).catch(cause => {
      if (!controller.signal.aborted && requestId.current === attempt) setError(cause instanceof Error ? cause.message : "Unable to load GIFs. Please try again.")
    }).finally(() => {
      if (!controller.signal.aborted && requestId.current === attempt) setBusy(false)
    })
    return () => { controller.abort(); if (controllerRef.current === controller) controllerRef.current = null }
  }, [search])

  function startSearch(value: string) {
    if (disabled) return
    controllerRef.current?.abort()
    requestId.current++
    setGifs([])
    setNextOffset(null)
    setError("")
    setBusy(true)
    setSearch(previous => ({ query: value, offset: 0, attempt: (previous?.attempt || 0) + 1 }))
  }

  return <div className="stack">
    <>
      <form className="relative" onSubmit={event => { event.preventDefault(); startSearch(query) }}>
        <Input value={query} onChange={event => setQuery(event.target.value)} maxLength={50} placeholder="Search GIPHY" aria-label="Search GIPHY" disabled={disabled} className="!pr-12" />
        <button type="submit" className="round absolute inset-y-0 right-1 my-auto !mx-0" disabled={disabled} aria-label="Search" title="Search"><Search aria-hidden="true" /></button>
      </form>
      {!search && <div className="picks-empty">
        <p>Search for a reaction, or browse trending GIFs.</p>
        <Button type="button" variant="secondary" disabled={disabled} onClick={() => { setQuery(""); startSearch("") }}>Browse trending</Button>
      </div>}
      <div aria-busy={busy} className="picks">
        {gifs.length > 0 && <div className="tiles">{gifs.map((gif, index) => <button key={`${gif.id}-${index}`} type="button" disabled={disabled || busy} className="tile" aria-label={`Choose ${gif.title}`} onClick={() => onSelect(giphyPageUrl(gif.id))}>
          <span className="tile-picture"><img src={gif.previewUrl} alt={gif.alt} referrerPolicy="no-referrer" loading="lazy" decoding="async" /></span>
          {gif.creator && <span className="tile-note mt-1">@{gif.creator}</span>}
        </button>)}</div>}
        {busy && <p role="status" className="help flex items-center justify-center gap-2 p-4"><Loader2 className="size-4 animate-spin" aria-hidden="true" />Loading GIFs…</p>}
        {search && !busy && !error && !gifs.length && <p role="status" className="picks-empty">No GIFs found. Try another search.</p>}
      </div>
      {error && <div role="alert" className="flex flex-wrap items-center justify-between gap-2"><p>{error}</p><Button type="button" size="sm" variant="secondary" disabled={disabled || busy} onClick={() => setSearch(previous => previous && { ...previous, attempt: previous.attempt + 1 })}>Try again</Button></div>}
      {nextOffset !== null && !error && <Button type="button" variant="secondary" className="justify-self-center" disabled={busy || disabled} onClick={() => setSearch(previous => previous && { ...previous, offset: nextOffset, attempt: previous.attempt + 1 })}>Load more</Button>}
    </>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2"><a href="https://giphy.com" target="_blank" rel="noopener noreferrer" className="shrink-0"><GiphyAttribution /></a><p className="help flex-[1_1_14rem]">GIPHY can see your searches and the GIFs you load. Your conversations are not sent to GIPHY.</p></div>
  </div>
}
