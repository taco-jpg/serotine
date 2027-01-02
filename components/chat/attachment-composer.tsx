"use client"

import { useCallback, useEffect, useImperativeHandle, useRef, useState, type ReactNode, type RefObject } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog"
import { FileTile } from "@/components/ui/file-tile"
import { Check, FolderPlus, Loader2, Mic, Paperclip, Play, RotateCw, Settings2, Square, X } from "@/components/ui/icons"
import { AudioPlayer } from "./audio-player"
import { MAX_FILE_BYTES, attachmentFileLimit, attachmentPreviewKind, formatFileSize, safeFilename, validateAttachmentFile, type AttachmentCaption, type AttachmentKind, type AttachmentProgress, type PreparedAttachment } from "@/lib/attachments"
import { bindFileInputEvents } from "./file-input-events"
import { ignoreDoubleClick, isRepeatedPointerPress, rememberPointerPress, type PointerPress } from "@/lib/focus"
import { compactAttachment } from "@/lib/compact-attachment"
import { AutoCompactFilesSetting, useAutoCompactFiles } from "./use-auto-compact-files"
import { closeFromBackdrop } from "./attachment-view"
import { FileBankPicker } from "./file-bank-picker"
import { GifPicker } from "./gif-picker"
import { ToolMenu } from "./tool-menu"
import { saveBankFiles } from "@/lib/file-bank"

const RECORDING_LIMIT_SECONDS = 300
const MAX_QUEUED_FILES = 8
// A second click of a double-click must neither end a recording that just began nor send one that just ended.
const DOUBLE_CLICK_MS = 500
type StageFile = (file: File, kind: AttachmentKind, onProgress?: AttachmentProgress, signal?: AbortSignal) => Promise<PreparedAttachment>
type PublishFile = (prepared: PreparedAttachment, caption?: AttachmentCaption) => Promise<unknown>
type FileStage = {
  controller: AbortController
  scope: string
  status: "waiting" | "uploading" | "ready" | "failed" | "discarded"
  percent: number
  error?: string
  prepared?: PreparedAttachment
  ready: Promise<PreparedAttachment | null>
  settle: (prepared: PreparedAttachment | null) => void
  stage: StageFile
  discard: (prepared: PreparedAttachment) => Promise<unknown>
}
type PendingFile = { id: number; file: File; kind: AttachmentKind; originalBytes?: number; stage?: FileStage; publishing?: boolean }

// Files and recordings that were not sent yet wait here while another chat is open.
const unsent = new Map<string, Pick<PendingFile, "file" | "kind" | "originalBytes">[]>()

export type AttachmentComposerState = { count: number; unavailable: boolean }
export type AttachmentComposerHandle = {
  getState: () => AttachmentComposerState
  record: (event?: React.MouseEvent) => void
  sendAll: (caption: AttachmentCaption, onFirstSent: () => void) => Promise<void>
}

function AttachmentPreview({ item }: { item: PendingFile }) {
  const [url, setUrl] = useState("")
  const previewKind = attachmentPreviewKind(item.file.type.split(";")[0])
  useEffect(() => {
    if (!previewKind) return
    const objectUrl = URL.createObjectURL(item.file)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [item.file, previewKind])

  const name = safeFilename(item.file.name)
  if (url && previewKind === "audio") return <AudioPlayer blob={item.file} cacheKey={`draft:${item.file.name}:${item.file.size}`} voice={item.kind === "voice"}><audio preload="metadata" src={url} aria-label={item.kind === "voice" ? "Preview voice message" : `Preview ${name}`} /></AudioPlayer>
  if (url && previewKind) return <Dialog>
    <DialogTrigger asChild><button type="button" className="tray-open" aria-label={`Preview ${name}`}>{previewKind === "image" ? <img src={url} alt="" className="tray-image" /> : <><video muted playsInline preload="metadata" src={url} aria-hidden="true" className="tray-image" /><Play aria-hidden="true" /></>}</button></DialogTrigger>
    <DialogContent className="lightbox" onClick={closeFromBackdrop}>
      <DialogHeader><DialogTitle>{name}</DialogTitle><DialogDescription>{formatFileSize(item.file.size)}</DialogDescription></DialogHeader>
      {previewKind === "image" ? <img src={url} alt={name} /> : <video controls autoPlay playsInline src={url} aria-label={`Play ${name}`} />}
    </DialogContent>
  </Dialog>
  return <FileTile name={name} mime={item.file.type} />
}

export function AttachmentComposer({ owner = "", scopeKey = "", disabled = false, maxFileBytes = attachmentFileLimit(), captureRef, pasteRef, composerRef, onStateChange, onSend, onStage, onPublish, onDiscard, onSelectGif, extraActions, toolbarVisible = true, toolbarId, onToolbarClose, voiceTool = true, children }: {
  owner?: string
  scopeKey?: string
  disabled?: boolean
  maxFileBytes?: number
  captureRef?: RefObject<HTMLDivElement | null>
  pasteRef?: RefObject<HTMLTextAreaElement | null>
  composerRef?: RefObject<AttachmentComposerHandle | null>
  onStateChange?: (state: AttachmentComposerState) => void
  onSend?: (file: File, kind: AttachmentKind, onProgress?: AttachmentProgress, caption?: AttachmentCaption) => Promise<unknown>
  onStage?: StageFile
  onPublish?: PublishFile
  onDiscard?: (prepared: PreparedAttachment) => Promise<unknown>
  onSelectGif?: (url: string) => void
  extraActions?: ReactNode
  toolbarVisible?: boolean
  toolbarId?: string
  onToolbarClose?: () => void
  /** Off where the message field has its own microphone button. */
  voiceTool?: boolean
  children?: ReactNode
}) {
  const input = useRef<HTMLInputElement>(null)
  const localTarget = useRef<HTMLDivElement>(null)
  const queueRef = useRef<PendingFile[]>([])
  const currentScope = `${owner}\n${scopeKey}`
  const scopeRef = useRef(currentScope)
  scopeRef.current = currentScope
  const activeStages = useRef(new Set<FileStage>())
  const pumpRef = useRef<() => void>(() => {})
  const nextFileId = useRef(0)
  const disabledRef = useRef(disabled)
  disabledRef.current = disabled
  const preparationId = useRef(0)
  const preparingRef = useRef(false)
  const mounted = useRef(true)
  const busyRef = useRef(false)
  const requestingRef = useRef(false)
  const recordingRef = useRef(false)
  const recorder = useRef<MediaRecorder | null>(null)
  const stream = useRef<MediaStream | null>(null)
  const discardRecording = useRef(false)
  const recordingSince = useRef(0)
  const recordingStartPress = useRef<PointerPress | null>(null)
  const stopButton = useRef<HTMLButtonElement>(null)
  const requestId = useRef(0)
  const [queue, setQueue] = useState<PendingFile[]>([])
  const [error, setError] = useState("")
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState(0)
  const [requesting, setRequesting] = useState(false)
  const [recording, setRecording] = useState(false)
  const [seconds, setSeconds] = useState(0)
  const [dragging, setDragging] = useState(false)
  const [preparing, setPreparing] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [savingToBank, setSavingToBank] = useState<File | null>(null)
  const [savedToBank, setSavedToBank] = useState<readonly File[]>([])
  const [autoCompact, setAutoCompact] = useAutoCompactFiles()

  const refreshQueue = useCallback(() => { if (mounted.current) setQueue([...queueRef.current]) }, [])

  const discardStage = useCallback((stage: FileStage) => {
    if (stage.status === "discarded") return
    stage.status = "discarded"
    stage.controller.abort()
    stage.settle(null)
    if (stage.prepared) void stage.discard(stage.prepared).catch(() => {})
  }, [])

  const pumpStages = useCallback(() => {
    if (!mounted.current) return
    for (const item of queueRef.current) {
      if (activeStages.current.size >= 2) break
      const stage = item.stage
      if (!stage || stage.status !== "waiting" || stage.scope !== scopeRef.current) continue
      stage.status = "uploading"
      activeStages.current.add(stage)
      refreshQueue()
      void Promise.resolve().then(() => {
        if (stage.controller.signal.aborted) return null
        return stage.stage(item.file, item.kind, percent => {
          if (stage.status !== "uploading") return
          stage.percent = Math.max(0, Math.min(100, Math.round(percent)))
          if (stage.scope === scopeRef.current) refreshQueue()
        }, stage.controller.signal)
      }).then(async prepared => {
        if (!prepared) return
        if (!mounted.current || stage.scope !== scopeRef.current || stage.controller.signal.aborted) {
          await stage.discard(prepared).catch(() => {})
          return
        }
        stage.prepared = prepared
        stage.status = "ready"
        stage.percent = 100
        stage.settle(prepared)
      }).catch(cause => {
        if (stage.status === "discarded") return
        stage.status = "failed"
        stage.error = cause instanceof Error ? cause.message : "Upload failed. Please try again."
        stage.settle(null)
      }).finally(() => {
        activeStages.current.delete(stage)
        if (stage.scope === scopeRef.current) refreshQueue()
        pumpRef.current()
      })
    }
  }, [refreshQueue])
  pumpRef.current = pumpStages

  const addStage = useCallback((item: PendingFile) => {
    if (!onStage || !onPublish) return item
    let settle!: FileStage["settle"]
    const ready = new Promise<PreparedAttachment | null>(resolve => { settle = resolve })
    item.stage = {
      controller: new AbortController(), scope: scopeRef.current, status: "waiting", percent: 0, ready, settle,
      stage: onStage, discard: onDiscard || (prepared => prepared.discard()),
    }
    return item
  }, [onStage, onPublish, onDiscard])
  const addStageRef = useRef(addStage)
  addStageRef.current = addStage

  function releaseMicrophone(expectedStream = stream.current) {
    expectedStream?.getTracks().forEach(track => track.stop())
    if (stream.current === expectedStream) stream.current = null
  }

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      requestId.current++
      preparationId.current++
      for (const item of queueRef.current) if (item.stage && !item.publishing) discardStage(item.stage)
      discardRecording.current = true
      if (recorder.current?.state !== "inactive") recorder.current?.stop()
      recorder.current = null
      releaseMicrophone()
    }
  }, [discardStage])

  useEffect(() => {
    return () => {
      preparationId.current++
      requestId.current++
      const left = queueRef.current.filter(item => !item.publishing)
      if (left.length) unsent.set(currentScope, left.map(({ file, kind, originalBytes }) => ({ file, kind, originalBytes })))
      else unsent.delete(currentScope)
      for (const item of left) if (item.stage) discardStage(item.stage)
      queueRef.current = []
      busyRef.current = false
      preparingRef.current = false
      requestingRef.current = false
      recordingRef.current = false
      discardRecording.current = true
      if (recorder.current?.state === "recording") recorder.current.stop()
      releaseMicrophone()
    }
  }, [currentScope, discardStage])

  useEffect(() => {
    setBusy(false); setPreparing(false); setRequesting(false); setRecording(false); setError("")
    queueRef.current = (unsent.get(currentScope) || []).map(item => addStageRef.current({ ...item, id: nextFileId.current++ }))
    unsent.delete(currentScope)
    setQueue(queueRef.current)
    pumpRef.current()
  }, [currentScope])

  const unsaved = queue.length > 0 || recording
  useEffect(() => {
    if (!unsaved) return
    // Files and recordings only live in this page, so a reload asks first.
    const warn = (event: BeforeUnloadEvent) => event.preventDefault()
    window.addEventListener("beforeunload", warn)
    return () => window.removeEventListener("beforeunload", warn)
  }, [unsaved])

  const getState = useCallback((): AttachmentComposerState => ({
    count: queueRef.current.length,
    unavailable: !mounted.current || disabledRef.current || busyRef.current || preparingRef.current || recordingRef.current || requestingRef.current,
  }), [])

  useEffect(() => {
    onStateChange?.(getState())
  }, [queue, busy, preparing, recording, requesting, disabled, getState, onStateChange])

  useEffect(() => {
    if (!recording) return
    const started = Date.now()
    const timer = setInterval(() => {
      const elapsed = Math.floor((Date.now() - started) / 1000)
      setSeconds(elapsed)
      if (elapsed >= RECORDING_LIMIT_SECONDS && recorder.current?.state === "recording") recorder.current.stop()
    }, 250)
    return () => clearInterval(timer)
  }, [recording])

  const replaceQueue = useCallback((files: PendingFile[]) => {
    queueRef.current = files
    setQueue(files)
  }, [])

  const chooseFiles = useCallback(async (files: File[]) => {
    if (!files.length || getState().unavailable) return false
    const attempt = ++preparationId.current
    const selectionScope = scopeRef.current
    preparingRef.current = true
    setPreparing(true)
    setError("")
    try {
      if (queueRef.current.length + files.length > MAX_QUEUED_FILES) throw new Error(queueRef.current.length ? `You can queue up to ${MAX_QUEUED_FILES} files. Send or remove a file before adding more.` : `You can send up to ${MAX_QUEUED_FILES} files at once. Choose fewer.`)
      const prepared: PendingFile[] = []
      for (const original of files) {
        validateAttachmentFile(original, autoCompact ? MAX_FILE_BYTES : maxFileBytes)
        const result = await compactAttachment(original, autoCompact)
        if (!mounted.current || preparationId.current !== attempt || scopeRef.current !== selectionScope) return false
        validateAttachmentFile(result.file, maxFileBytes)
        prepared.push({ id: nextFileId.current++, file: result.file, kind: "file", ...(result.compacted ? { originalBytes: result.originalBytes } : {}) })
      }
      replaceQueue([...queueRef.current, ...prepared])
      prepared.forEach(addStage)
      pumpStages()
      setError("")
      pasteRef?.current?.focus()
      return true
    } catch (cause) {
      if (mounted.current && preparationId.current === attempt) setError(cause instanceof Error ? cause.message : "Unable to select this file.")
      return false
    } finally {
      if (preparationId.current === attempt) {
        preparingRef.current = false
        if (mounted.current) setPreparing(false)
      }
    }
  }, [getState, autoCompact, replaceQueue, maxFileBytes, pasteRef, addStage, pumpStages])

  useEffect(() => {
    const target = captureRef?.current || localTarget.current
    const pasteTarget = pasteRef?.current || localTarget.current
    if (!target || !pasteTarget) return
    return bindFileInputEvents(target, pasteTarget, {
      canAccept: () => !getState().unavailable,
      onFiles: files => { void chooseFiles(files) },
      onDragging: setDragging,
      onUnavailable: () => setError("Attachments are currently unavailable. Finish preparing, sending, or recording, then try again."),
    })
  }, [captureRef, pasteRef, getState, chooseFiles])

  useEffect(() => {
    if (disabled || busy || preparing || recording || requesting) setDragging(false)
  }, [disabled, busy, preparing, recording, requesting])

  async function startRecording(event?: React.MouseEvent) {
    if (getState().unavailable || queueRef.current.length) return
    if (typeof MediaRecorder === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setError("Voice recording is not available in this browser. You can attach an audio file instead.")
      return
    }
    const attempt = ++requestId.current
    recordingStartPress.current = rememberPointerPress(event)
    setError("")
    requestingRef.current = true
    setRequesting(true)
    discardRecording.current = false
    try {
      const media = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mounted.current || requestId.current !== attempt) { media.getTracks().forEach(track => track.stop()); return }
      stream.current = media
      const mimeType = ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/mp4"].find(type => MediaRecorder.isTypeSupported(type))
      const instance = new MediaRecorder(media, { ...(mimeType ? { mimeType } : {}), audioBitsPerSecond: 32_000 })
      recorder.current = instance
      const pieces: BlobPart[] = []
      let totalBytes = 0
      instance.ondataavailable = event => {
        if (requestId.current !== attempt || !mounted.current || discardRecording.current || !event.data.size) return
        totalBytes += event.data.size
        if (totalBytes > maxFileBytes) {
          discardRecording.current = true
          if (mounted.current) setError(`The recording reached ${formatFileSize(maxFileBytes)}. Please record a shorter message.`)
          if (instance.state === "recording") instance.stop()
          return
        }
        pieces.push(event.data)
        if (totalBytes > maxFileBytes - 64 * 1024 && instance.state === "recording") instance.stop()
      }
      instance.onerror = () => {
        releaseMicrophone(media)
        if (requestId.current !== attempt) return
        discardRecording.current = true
        recordingRef.current = false
        if (mounted.current) { setRecording(false); setError("Recording failed. Please try again.") }
      }
      instance.onstop = () => {
        releaseMicrophone(media)
        if (recorder.current === instance) recorder.current = null
        if (!mounted.current || requestId.current !== attempt) return
        recordingRef.current = false
        setRecording(false)
        if (discardRecording.current) return
        if (!totalBytes) { setError("No audio was recorded. Please try again."); return }
        const type = instance.mimeType || "audio/webm"
        const extension = type.includes("mp4") ? "m4a" : type.includes("ogg") ? "ogg" : "webm"
        const file = new File(pieces, `voice-${new Date().toISOString().replace(/[:.]/g, "-")}.${extension}`, { type })
        replaceQueue([addStage({ id: nextFileId.current++, file, kind: "voice" })])
        pumpStages()
      }
      instance.start(500)
      recordingSince.current = Date.now()
      setSeconds(0)
      recordingRef.current = true
      setRecording(true)
    } catch (cause) {
      releaseMicrophone()
      if (mounted.current && requestId.current === attempt) setError(cause instanceof DOMException && cause.name === "NotAllowedError" ? "Microphone access was denied. Allow it in your browser settings, or attach an audio file." : "Unable to access your microphone.")
    } finally {
      if (mounted.current && requestId.current === attempt) {
        requestingRef.current = false
        setRequesting(false)
      }
    }
  }

  function finishRecording(event: React.MouseEvent) {
    if (recorder.current?.state !== "recording" || Date.now() - recordingSince.current < DOUBLE_CLICK_MS) return
    recorder.current.stop()
    ignoreDoubleClick(event, DOUBLE_CLICK_MS)
  }

  function cancelRecording(event?: React.MouseEvent) {
    // A second press on the start button may now be over Cancel. Do not discard
    // a recording unless the user presses a distinct target or waits.
    if (event?.detail && isRepeatedPointerPress(recordingStartPress.current, event, DOUBLE_CLICK_MS)) return
    recordingStartPress.current = null
    requestId.current++
    discardRecording.current = true
    if (recorder.current?.state === "recording") recorder.current.stop()
    releaseMicrophone()
    requestingRef.current = false
    recordingRef.current = false
    setRequesting(false)
    setRecording(false)
  }

  const sendAll = useCallback(async (caption: AttachmentCaption, onFirstSent: () => void) => {
    if (getState().unavailable || !queueRef.current.length) return
    const files = [...queueRef.current]
    const sendScope = scopeRef.current
    const snapshot = { ...caption, ...(caption.mentions ? { mentions: [...caption.mentions] } : {}) }
    let firstSent = false
    busyRef.current = true
    setBusy(true)
    setProgress(0)
    setError("")
    try {
      for (const item of files) {
        if (!mounted.current || scopeRef.current !== sendScope) break
        if (!queueRef.current.includes(item)) continue
        setProgress(0)
        validateAttachmentFile(item.file, maxFileBytes)
        if (item.stage) {
          const stage = item.stage
          const prepared = await stage.ready
          if (!mounted.current || scopeRef.current !== sendScope) break
          if (stage.status === "discarded" || !queueRef.current.includes(item)) continue
          if (!prepared) throw new Error(stage.error || "This upload is unavailable. Remove the file and try again.")
          if (disabledRef.current) throw new Error("Attachments are currently unavailable. Please try again when this conversation is ready.")
          if (!onPublish) throw new Error("Attachments are not available in this conversation.")
          item.publishing = true
          refreshQueue()
          try { await onPublish(prepared, !firstSent ? snapshot : undefined) }
          catch (cause) {
            if (!mounted.current || scopeRef.current !== sendScope) discardStage(stage)
            throw cause
          }
          finally { item.publishing = false }
        } else {
          if (!onSend) throw new Error("Attachments are not available in this conversation.")
          await onSend(item.file, item.kind, percent => { if (mounted.current && scopeRef.current === sendScope) setProgress(percent) }, !firstSent ? snapshot : undefined)
        }
        queueRef.current = queueRef.current.filter(pending => pending !== item)
        if (mounted.current && scopeRef.current === sendScope) setQueue(queueRef.current)
        if (!firstSent) { firstSent = true; onFirstSent() }
        if (!mounted.current || scopeRef.current !== sendScope) break
      }
    } catch (cause) {
      if (mounted.current && scopeRef.current === sendScope) setError(cause instanceof Error ? cause.message : "Unable to send this file. Please try again.")
      throw cause
    } finally {
      if (scopeRef.current === sendScope) { busyRef.current = false; if (mounted.current) setBusy(false) }
    }
  }, [getState, maxFileBytes, onSend, onPublish, refreshQueue, discardStage])

  // The message field is hidden while recording, so it gets the focus back once it is there again.
  const wasRecording = useRef(false)
  useEffect(() => {
    if (wasRecording.current && !recording) pasteRef?.current?.focus()
    if (recording && document.activeElement === document.body) stopButton.current?.focus({ preventScroll: true })
    wasRecording.current = recording
  }, [recording, pasteRef])

  // The button that starts a recording can sit outside this component.
  const record = useRef(startRecording)
  record.current = startRecording
  useImperativeHandle(composerRef, () => ({ getState, sendAll, record: event => { void record.current(event) } }), [getState, sendAll])

  async function saveToBank(file: File) {
    if (!owner || savingToBank) return
    setSavingToBank(file); setError("")
    try {
      await saveBankFiles(owner, [file])
      if (mounted.current) setSavedToBank(saved => [...saved, file])
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : "Unable to save this file to your Backpack.")
    } finally { if (mounted.current) setSavingToBank(null) }
  }

  const unavailable = disabled || busy || preparing || recording || requesting
  return <div ref={localTarget} className="attachments" data-dragging={dragging || undefined} data-recording={requesting || recording || undefined}>
    <input ref={input} type="file" multiple className="hidden" aria-label="Choose attachments" disabled={unavailable} onChange={event => { void chooseFiles(Array.from(event.target.files || [])); event.target.value = "" }} />
    {dragging && <p role="status" className="attachments-drop">Drop files to preview before sending</p>}
    {!!queue.length && <div className="tray">
      <ul aria-label="Pending attachments">
        {queue.map(item => {
          const name = safeFilename(item.file.name), stage = item.stage, kept = savedToBank.includes(item.file)
          return <li key={item.id} data-voice={item.kind === "voice" || undefined}>
            <AttachmentPreview item={item} />
            <div className="tray-text">
              <p title={name}><span>{item.kind === "voice" ? "Voice message" : name}</span>{stage && <small>{formatFileSize(item.file.size)}</small>}</p>
              {stage
                ? <p role="status" className={stage.status === "failed" ? "text-destructive" : ""}>{item.publishing ? "Sending…" : stage.status === "waiting" ? "Waiting to upload…" : stage.status === "uploading" ? `Uploading · ${stage.percent}%` : stage.status === "ready" ? stage.prepared?.storage === "remote" ? "Uploaded · ready to send" : "Prepared · uploads when sent" : stage.error}</p>
                : <p>{formatFileSize(item.file.size)}</p>}
              {item.originalBytes !== undefined && <p>Compacted from {formatFileSize(item.originalBytes)} · extract .gz to open</p>}
              {stage?.status === "uploading" && <progress value={stage.percent} max={100} aria-label={`Upload ${name}`} />}
            </div>
            {stage?.status === "failed" && <button type="button" className="tray-action" disabled={busy || disabled} aria-label={`Retry ${name}`} title="Retry upload" onClick={() => { if (item.stage) discardStage(item.stage); addStage(item); refreshQueue(); pumpStages(); setError("") }}><RotateCw aria-hidden="true" /><span className="sr-only">Retry upload</span></button>}
            {owner && <button type="button" className="tray-action" disabled={!!savingToBank || kept} aria-label={kept ? `${name} is in your Backpack` : `Save ${name} to Backpack`} title={kept ? "Saved to Backpack" : "Save to Backpack"} onClick={() => void saveToBank(item.file)}>{savingToBank === item.file ? <Loader2 aria-hidden="true" className="animate-spin" /> : kept ? <Check aria-hidden="true" /> : <FolderPlus aria-hidden="true" />}</button>}
            <button type="button" className="tray-action" disabled={item.publishing || preparing || recording || requesting || (busy && !stage)} aria-label={`Remove ${name}`} title="Remove" onClick={() => {
              if (item.publishing) return
              if (item.stage) discardStage(item.stage)
              replaceQueue(queueRef.current.filter(pending => pending !== item)); pumpStages(); setError(""); pasteRef?.current?.focus()
            }}><X aria-hidden="true" /></button>
          </li>
        })}
      </ul>
      <p role="status" className={busy ? "tray-note" : "sr-only"}>{!busy ? `${queue.length} ${queue.length === 1 ? "attachment" : "attachments"} ready · add text or send as is`
        : queue.some(item => item.stage) ? "Sending when uploads finish. Your submitted text is attached."
        : <>Sending attachments · {progress}% <progress value={progress} max={100} aria-label="File prepared for sending" /></>}</p>
    </div>}
    {preparing && <p role="status" className="attachments-note">Preparing attachments…</p>}
    {error && <p role="alert" className="attachments-note text-destructive">{error}</p>}
    {(requesting || recording) && <div className="recorder" data-live={recording || undefined}>
      <span aria-hidden="true" className="recorder-dot" />
      <p role="status">{requesting ? "Waiting for microphone permission…" : <><span className="recorder-word">Recording </span>{`${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`}</>}</p>
      <Button type="button" size="sm" variant="ghost" onClick={cancelRecording}>Cancel</Button>
      {recording && <Button type="button" size="sm" ref={stopButton} onClick={finishRecording}><Square aria-hidden="true" />Stop & preview</Button>}
    </div>}
    {children}
    <ToolMenu id={toolbarId} open={toolbarVisible} onClose={onToolbarClose}>
      <button type="button" className="tool" aria-label="Attach files" disabled={unavailable} onClick={() => input.current?.click()}><Paperclip aria-hidden="true" /><span>Attach files</span></button>
      {onSelectGif && <GifPicker disabled={unavailable} onSelectGif={onSelectGif} />}
      {owner && <FileBankPicker owner={owner} disabled={unavailable} onSelectFile={async file => { if (!await chooseFiles([file])) throw new Error("Unable to queue this file. Send or remove a queued file, then try again.") }} />}
      {voiceTool && <button type="button" className="tool" aria-label="Record voice message" disabled={unavailable || queue.length > 0} onClick={event => void startRecording(event)}><Mic aria-hidden="true" /><span>Voice message</span></button>}
      {extraActions}
      <button type="button" className="tool" data-keep-open="" aria-label="Attachment settings" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(value => !value)}><Settings2 aria-hidden="true" /><span>Attachment settings</span></button>
      <div className={settingsOpen && toolbarVisible ? "tool-settings" : "hidden"}>
        <p>Files up to {formatFileSize(maxFileBytes)} each{maxFileBytes < attachmentFileLimit() ? " in this group" : ""}. You can also drop files into the chat or paste them into the message box.</p>
        {maxFileBytes < attachmentFileLimit() && <p>Larger groups have a smaller limit because files are sent separately to each member. Direct chats support {formatFileSize(attachmentFileLimit())}.</p>}
        <AutoCompactFilesSetting enabled={autoCompact} onChange={setAutoCompact} disabled={unavailable} />
      </div>
    </ToolMenu>
  </div>
}
