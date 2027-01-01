"use client"

import { useEffect, useRef, useState } from "react"
import { saveDownload } from "@/lib/save-download"
import { AudioPlayer } from "@/components/chat/audio-player"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { FileTile } from "@/components/ui/file-tile"
import { Download, X } from "@/components/ui/icons"
import type { Identity } from "@/lib/identity"
import { downloadRemoteAttachment, MAX_AUTO_PREVIEW_BYTES, type AttachmentDownload } from "@/lib/file-upload-client"
import type { AttachmentMeta } from "@/lib/messaging-types"
import { assembleAttachment, attachmentPreviewKind, attachmentProgress, formatFileSize, isAttachmentMeta, safeFilename, type AttachmentChunk } from "@/lib/attachments"

type AttachmentSnapshot = { metadata: AttachmentMeta; chunks: AttachmentChunk[] }
const metadataFields = ["id", "name", "mime", "size", "chunks", "sha256", "kind", "duration"] as const
const sameChunks = (left: AttachmentChunk[], right: AttachmentChunk[]) => left.length === right.length
  && left.every((chunk, index) => chunk.index === right[index].index && chunk.data === right[index].data)

function snapshotAttachment(previous: AttachmentSnapshot | null, metadata: AttachmentMeta, chunks: AttachmentChunk[]): AttachmentSnapshot {
  const sameMetadata = previous && metadataFields.every(field => previous.metadata[field] === metadata[field])
  // Compare the existing base64 strings directly: serializing them here copies
  // tens of megabytes on every message update or keystroke in a media-heavy chat.
  if (sameMetadata && sameChunks(previous.chunks, chunks)) return previous
  // Keep a small immutable snapshot so replacement, mutation and missing pieces
  // invalidate the verified URL. Arrival order alone must not restart a GIF.
  const pieces = chunks.map(({ index, data }) => ({ index, data })).sort((a, b) => a.index - b.index)
  if (sameMetadata && sameChunks(previous.chunks, pieces)) return previous
  return { metadata: { ...metadata }, chunks: pieces }
}

// A row that scrolls away and back loads its photo again. Remembering the shape keeps the
// space ready, so the conversation never jumps while it does.
const shapes = new Map<string, { width: number; height: number }>()
const MAX_WIDTH = 400, MAX_HEIGHT = 416
function shapeOf(metadata: AttachmentMeta): React.CSSProperties | undefined {
  const shape = shapes.get(metadata.sha256)
  if (!shape) return undefined
  const scale = Math.min(1, MAX_WIDTH / shape.width, MAX_HEIGHT / shape.height)
  return { width: Math.round(shape.width * scale), aspectRatio: `${shape.width} / ${shape.height}` }
}
function remember(metadata: AttachmentMeta, width: number, height: number) {
  if (width && height) shapes.set(metadata.sha256, { width, height })
}

/** The viewer fills the window, so the dark around a photo has to close it. */
export function closeFromBackdrop(event: React.MouseEvent<HTMLElement>) {
  if (event.target === event.currentTarget) event.currentTarget.querySelector<HTMLElement>('[data-slot="dialog-close"]')?.click()
}

/** The picture, film or recording itself. Shared by files kept in the chat and files on the relay. */
function preview(metadata: AttachmentMeta, url: string, blob: Blob | undefined, onError: () => void) {
  const kind = attachmentPreviewKind(metadata.mime), name = safeFilename(metadata.name), voice = metadata.kind === "voice"
  if (kind === "image") return <Dialog key={url}>
    <DialogTrigger asChild><button type="button" aria-label={`Enlarge ${name}`} className="media-open"><img src={url} alt={name} decoding="async" style={shapeOf(metadata)} onLoad={event => remember(metadata, event.currentTarget.naturalWidth, event.currentTarget.naturalHeight)} onError={onError} /></button></DialogTrigger>
    <DialogContent className="lightbox" onClick={closeFromBackdrop}>
      <DialogHeader><DialogTitle>{name}</DialogTitle><DialogDescription>{formatFileSize(metadata.size)}</DialogDescription></DialogHeader>
      <img src={url} alt={name} decoding="async" onError={onError} />
      <a href={url} download={name}><Download />Download original</a>
    </DialogContent>
  </Dialog>
  if (kind === "video") return <video controls playsInline preload="metadata" src={url} aria-label={`Play ${name}`} style={shapeOf(metadata)} onLoadedMetadata={event => remember(metadata, event.currentTarget.videoWidth, event.currentTarget.videoHeight)} onError={onError}>Your browser cannot play this video. Download it instead.</video>
  return <AudioPlayer blob={blob} cacheKey={metadata.sha256} duration={metadata.duration} voice={voice}><audio preload="metadata" src={url} aria-label={voice ? "Voice message" : name} onError={onError} /></AudioPlayer>
}

const details = (metadata: AttachmentMeta) => `${formatFileSize(metadata.size)}${metadata.mime === "image/gif" ? " · GIF" : ""}`

export function AttachmentView({ metadata, chunks, identity }: { metadata: AttachmentMeta; chunks: AttachmentChunk[]; identity?: Identity | null }) {
  const [result, setResult] = useState<{ snapshot: AttachmentSnapshot; url?: string; blob?: Blob; error?: string } | null>(null)
  const [failedPreviewUrl, setFailedPreviewUrl] = useState<string | null>(null)
  const previousSnapshot = useRef<AttachmentSnapshot | null>(null)
  const valid = isAttachmentMeta(metadata)
  const snapshot = valid ? snapshotAttachment(previousSnapshot.current, metadata, chunks) : null
  previousSnapshot.current = snapshot
  const progress = attachmentProgress(metadata, chunks)
  const complete = progress === 100
  useEffect(() => {
    if (!snapshot || !complete || metadata.remote) return
    let disposed = false
    let objectUrl: string | undefined
    assembleAttachment(snapshot.metadata, snapshot.chunks).then(blob => {
      if (disposed) return
      objectUrl = URL.createObjectURL(blob)
      setResult({ snapshot, url: objectUrl, blob })
    }).catch(cause => {
      if (!disposed) setResult({ snapshot, error: cause instanceof Error ? cause.message : "Unable to open this attachment." })
    })
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [snapshot, complete])

  if (!valid) return <p role="alert" className="file-note text-destructive">This attachment has invalid details.</p>
  if (metadata.remote) return <RemoteAttachmentView key={metadata.id + metadata.sha256} metadata={metadata} identity={identity} />
  const activeResult = result?.snapshot === snapshot ? result : null
  const kind = attachmentPreviewKind(metadata.mime)
  const name = safeFilename(metadata.name)
  const url = activeResult?.url
  const failed = !!url && failedPreviewUrl === url
  const download = url && <a href={url} download={name} aria-label={`Download ${name}`} title={`Download ${name}`} className="file-action"><Download /></a>
  const waiting = !complete ? <div role="status">
    <span>Receiving file · {progress}%</span>
    <progress aria-label="File received" max={100} value={progress} />
  </div> : !activeResult && <p role="status">Checking file…</p>
  // Until it has arrived, a photo keeps a place of its own size.
  if ((kind === "image" || kind === "video") && !failed && !activeResult?.error) return <div className="media" data-kind={kind}>
    {url ? preview(metadata, url, activeResult.blob, () => setFailedPreviewUrl(url)) : <div className="media-wait" style={shapeOf(metadata)}>{waiting}</div>}
    {download}
  </div>
  if (kind === "audio" && metadata.kind === "voice" && url && !failed) return <div className="file" data-kind="voice">{preview(metadata, url, activeResult.blob, () => setFailedPreviewUrl(url))}{download}</div>
  return <div className="file">
    <FileTile name={name} mime={metadata.mime} />
    <div className="file-text">
      <p title={name}>{metadata.kind === "voice" ? "Voice message" : name}</p>
      {activeResult?.error ? <p role="alert" className="text-destructive">{activeResult.error}</p> : waiting || <p>{details(metadata)}</p>}
      {failed && <p role="status">Your browser cannot show this {kind}. You can still download it.</p>}
      {kind === "audio" && url && !failed && preview(metadata, url, activeResult.blob, () => setFailedPreviewUrl(url))}
    </div>
    {download}
  </div>
}


type DownloadSession = { descriptor: string; active: boolean; controller?: AbortController; resource?: AttachmentDownload; url?: string }
function RemoteAttachmentView({ metadata, identity }: { metadata: AttachmentMeta; identity?: Identity | null }) {
  const [state, setState] = useState<{ progress: number; loading?: boolean; url?: string; blob?: Blob; error?: string; saved?: boolean }>({ progress: 0 })
  const [previewFailed, setPreviewFailed] = useState(false)
  const sessionRef = useRef<DownloadSession | null>(null)
  // The descriptor is small (at most 256 hashes). A changed signed descriptor
  // invalidates an existing download immediately, including in-place mutations.
  const descriptor = JSON.stringify(metadata)
  const identityKey = identity?.publicKey
  const kind = attachmentPreviewKind(metadata.mime), name = safeFilename(metadata.name)

  async function download(session: DownloadSession, autoPreview: boolean) {
    if (!identity || !session.active || session.descriptor !== descriptor || session.controller) return
    const controller = new AbortController()
    session.controller = controller
    setState({ progress: 0, loading: true })
    try {
      const resource = await downloadRemoteAttachment(metadata, identity, { preview: autoPreview, signal: controller.signal,
        onProgress: progress => { if (session.active) setState({ progress, loading: true }) } })
      if (!session.active || controller.signal.aborted) { await resource.dispose(); return }
      if (session.url) URL.revokeObjectURL(session.url)
      await session.resource?.dispose()
      session.resource = resource
      session.url = resource.blob ? URL.createObjectURL(resource.blob) : undefined
      setState({ progress: 100, url: session.url, blob: resource.blob, saved: !resource.blob })
      // Memory/OPFS fallback needs an explicit browser download after verification.
      if (!autoPreview && session.url) {
        if (resource.blob) await saveDownload(resource.blob, name)
      }
    } catch (error) {
      if (session.active) setState({ progress: 0, error: controller.signal.aborted || (error instanceof DOMException && error.name === "AbortError")
        ? undefined : error instanceof Error ? error.message : "The file could not be downloaded. Retry the download." })
    } finally { session.controller = undefined }
  }

  useEffect(() => {
    const session: DownloadSession = { descriptor, active: true }
    sessionRef.current = session
    setState({ progress: 0 }); setPreviewFailed(false)
    if (identity && kind && metadata.size <= MAX_AUTO_PREVIEW_BYTES) void download(session, true)
    return () => {
      session.active = false; session.controller?.abort()
      if (session.url) URL.revokeObjectURL(session.url)
      void session.resource?.dispose()
    }
    // The descriptor includes every download-affecting field; this prevents a
    // refreshed message object from restarting a large transfer while typing.
  }, [descriptor, identityKey])

  const currentDescriptor = sessionRef.current?.descriptor === descriptor
  const url = currentDescriptor ? state.url : undefined
  const show = url && kind && !previewFailed ? preview(metadata, url, state.blob, () => setPreviewFailed(true)) : null
  const expires = metadata.remote?.expiresAt ? new Date(metadata.remote.expiresAt).toLocaleDateString(undefined, { month: "short", day: "numeric" }) : null
  const action = state.loading ? <button type="button" aria-label={`Cancel downloading ${name}`} title="Cancel" className="file-action" onClick={() => sessionRef.current?.controller?.abort()}><X /></button>
    : url ? <a href={url} download={name} aria-label={`Download ${name}`} title={`Download ${name}`} className="file-action"><Download /></a>
      : <button type="button" disabled={!identity} aria-label={`Download ${name}`} title={`Download ${name}. The copy you download is checked and stays on this device; the server copy is temporary.`} className="file-action" onClick={() => { if (sessionRef.current) void download(sessionRef.current, false) }}><Download /></button>
  const waiting = state.loading && <div role="status"><span>Downloading · {state.progress}%</span><progress aria-label="File downloaded" max={100} value={state.progress} /></div>
  if (kind === "image" || kind === "video") {
    if (show) return <div className="media" data-kind={kind}>{show}{action}</div>
    if (state.loading && metadata.size <= MAX_AUTO_PREVIEW_BYTES) return <div className="media" data-kind={kind}><div className="media-wait" style={shapeOf(metadata)}>{waiting}</div>{action}</div>
  }
  if (show && metadata.kind === "voice") return <div className="file" data-kind="voice">{show}{action}</div>
  return <div className="file">
    <FileTile name={name} mime={metadata.mime} />
    <div className="file-text">
      <p title={name}>{metadata.kind === "voice" ? "Voice message" : name}</p>
      {waiting || <p>{details(metadata)}{!url && !state.saved && expires ? ` · until ${expires}` : ""}</p>}
      {state.saved && <p role="status">File saved.</p>}
      {state.error && <p role="alert" className="text-destructive">{state.error}</p>}
      {previewFailed && <p role="status">Your browser cannot show this file. You can still download it.</p>}
      {show}
    </div>
    {action}
  </div>
}
