"use client"

import Link from "next/link"
import { ConnectionDetails } from "./connection-details"
import { useEffect, useRef, useState } from "react"
import { ChevronDown, Expand, Loader2, MicOff, Phone, PhoneOff, RotateCw, Settings2, Video, Volume2, X } from "@/components/ui/icons"
import { CallControl, CallOptions, CameraControl, DeviceRow, durationLabel, EndControl, MicrophoneControl, SwitchCameraControl } from "./call-parts"
import { useCalling } from "@/components/calling-provider"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { IdentityIcon } from "@/components/ui/identity-icon"
import type { CallPhase } from "@/lib/call-types"
import { CallRinger, type CallSoundStatus } from "@/lib/call-ringer"

const labels: Record<CallPhase, string> = { idle: "Ready", preparing: "Preparing devices", preview: "Ready to connect", incoming: "Incoming call", ringing: "Calling…", connecting: "Connecting", connected: "Connected", reconnecting: "Reconnecting", ended: "Call ended", declined: "Call declined", unanswered: "No answer", busy: "Busy", failed: "Call failed" }
const terminal = (phase: CallPhase) => ["idle", "ended", "declined", "unanswered", "busy", "failed"].includes(phase)

function StreamVideo({ stream, label, mirror = false }: { stream: MediaStream | null; label: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const node = ref.current
    if (!node) return
    node.srcObject = stream
    if (stream) void node.play().catch(() => undefined)
    return () => { node.srcObject = null }
  }, [stream])
  return <video ref={ref} autoPlay muted playsInline aria-label={label} className={mirror ? "-scale-x-100" : undefined} />
}

const editable = (phase: CallPhase) => ["preview", "connecting", "connected", "reconnecting"].includes(phase)

function MediaControls() {
  const { engine, snapshot, run } = useCalling()
  if (!engine || !snapshot) return null
  const disabled = !editable(snapshot.phase)
  return <>
    <MicrophoneControl state={snapshot} disabled={disabled} onToggle={() => engine.toggleMicrophone()} />
    <CameraControl state={snapshot} disabled={disabled} onToggle={() => void run(() => engine.toggleCamera())} />
    {snapshot.cameraEnabled && <SwitchCameraControl disabled={disabled} onSwitch={() => void run(() => engine.switchCamera())} />}
  </>
}

function DeviceRows() {
  const { engine, snapshot, run } = useCalling()
  if (!engine || !snapshot) return null
  const microphones = snapshot.devices.filter(device => device.kind === "audioinput")
  const cameras = snapshot.devices.filter(device => device.kind === "videoinput")
  const disabled = !editable(snapshot.phase)
  return <>
    {microphones.length > 0 && <DeviceRow id="call-microphone" label="Microphone" fallback="Microphone" value={snapshot.microphoneId} devices={microphones} disabled={disabled} onSelect={id => void run(() => engine.selectMicrophone(id))} />}
    {cameras.length > 0 && snapshot.cameraEnabled && <DeviceRow id="call-camera" label="Camera" fallback="Camera" value={snapshot.cameraId} devices={cameras} disabled={disabled} onSelect={id => void run(() => engine.selectCamera(id))} />}
  </>
}

function CallSettingsDialog() {
  const { engine, snapshot, settingsOpen, setSettingsOpen, error } = useCalling()
  if (!engine || !snapshot) return null
  return <Dialog open={settingsOpen} onOpenChange={setSettingsOpen}>
    <DialogContent className="call-settings">
      <DialogHeader><DialogTitle>Call privacy and notifications</DialogTitle><DialogDescription>For this identity in this browser.</DialogDescription></DialogHeader>
      <label className="call-check"><span><span>Silence all incoming calls</span><span>Messages still arrive. Muted and archived chats are always silent.</span></span><input type="checkbox" className="size-5 accent-primary" checked={snapshot.settings.silenceIncoming} onChange={event => engine.updateSettings({ silenceIncoming: event.target.checked })} /></label>
      <dl className="call-facts">
        <div><dt>Encryption</dt><dd>Audio and video are encrypted between your devices and never pass through Serotine’s signaling server. The signaling service can see who is calling and when.</dd></div>
        <div><dt>Your network address</dt><dd>Calls connect directly when they can, so the other participants may see your network address. When a direct route is not available, Cloudflare TURN relays the encrypted packets.</dd></div>
        <div><dt>Recording</dt><dd>Serotine does not record calls. Another participant can still record on their own device.</dd></div>
        <div><dt>Staying reachable</dt><dd>Both people need Serotine open and running. A closed or suspended browser may miss calls, and switching apps on a phone can interrupt them.</dd></div>
      </dl>
      <ConnectionDetails connection={snapshot.connection} />
      {error && <p role="alert" className="call-note text-destructive">{error}</p>}
      <DialogFooter><Button type="button" className="min-h-11 sm:min-w-28" onClick={() => setSettingsOpen(false)}>Done</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

export function CallingSurface() {
  const { engine, snapshot, roomSnapshot, error: sharedError, clearError, run, setSettingsOpen } = useCalling()
  const profiles = useMessaging()
  const peerLabel = profiles.contacts.find(contact => contact.pub === snapshot?.peer)?.alias || profiles.getProfile(snapshot?.peer || "").displayName || snapshot?.peerLabel || "Contact"
  const error = roomSnapshot && roomSnapshot.phase !== "idle" ? null : sharedError
  const [expanded, setExpanded] = useState(false)
  const [options, setOptions] = useState(false)
  const wasActive = useRef(false)
  const [now, setNow] = useState(0)
  const [audioBlocked, setAudioBlocked] = useState(false)
  const [soundStatus, setSoundStatus] = useState<CallSoundStatus>("blocked")
  const audio = useRef<HTMLAudioElement>(null)
  const ringer = useRef<CallRinger | null>(null)
  useEffect(() => {
    if (!engine) return
    const next = new CallRinger({ onStatusChange: setSoundStatus })
    ringer.current = next
    setSoundStatus(next.getStatus())
    const sync = () => next.setCall(engine.getSnapshot())
    const unsubscribe = engine.subscribe(sync)
    const dispose = () => next.dispose()
    sync()
    // Unlock on ordinary page interactions, without prompting for media access.
    window.addEventListener("click", next.unlock, true)
    window.addEventListener("keydown", next.unlock, true)
    window.addEventListener("pagehide", dispose)
    window.addEventListener("serotine:identity-changing", dispose)
    return () => {
      unsubscribe(); next.dispose()
      if (ringer.current === next) ringer.current = null
      window.removeEventListener("click", next.unlock, true)
      window.removeEventListener("keydown", next.unlock, true)
      window.removeEventListener("pagehide", dispose)
      window.removeEventListener("serotine:identity-changing", dispose)
    }
  }, [engine])
  useEffect(() => {
    if (!snapshot?.connectedAt || terminal(snapshot.phase)) return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [snapshot?.connectedAt, snapshot?.phase])
  useEffect(() => {
    const node = audio.current
    if (!node) return
    node.srcObject = snapshot?.remoteStream ?? null
    setAudioBlocked(false)
    if (snapshot?.remoteStream) void node.play().catch(() => setAudioBlocked(true))
    return () => { node.srcObject = null }
  }, [snapshot?.remoteStream])
  useEffect(() => { if (!snapshot || terminal(snapshot.phase)) setExpanded(false) }, [snapshot?.phase])
  useEffect(() => { if (!expanded) setOptions(false) }, [expanded])
  // A video call opens on its picture once. After that it stays wherever it was put.
  const running = !!snapshot && ["connecting", "connected", "reconnecting"].includes(snapshot.phase)
  const opensWithVideo = running && snapshot.mode === "video" && snapshot.cameraEnabled
  useEffect(() => {
    if (opensWithVideo && !wasActive.current) setExpanded(true)
    wasActive.current = running
  }, [running, opensWithVideo])
  if (!engine || !snapshot) return null
  const hasCall = snapshot.phase !== "idle"
  const finished = terminal(snapshot.phase)
  const preflight = ["preparing", "preview"].includes(snapshot.phase)
  const incoming = snapshot.phase === "incoming"
  const active = running
  const live = snapshot.remoteCameraEnabled || snapshot.cameraEnabled
  const duration = durationLabel(snapshot.connectedAt, now)
  const problem = error || snapshot.error
  const retry = () => { if (snapshot.peer) void run(() => engine.prepareOutgoing(snapshot.peer!, snapshot.mode)) }
  const playAudio = () => { void audio.current?.play().then(() => setAudioBlocked(false)).catch(() => setAudioBlocked(true)) }
  const face = (size: number) => <IdentityIcon pubKey={snapshot.peer || ""} name={peerLabel} size={size} />
  const end = () => void run(() => engine.end())
  const notes = <>
    {problem && <p role="alert" className="call-note text-destructive">{problem}</p>}
    {snapshot.notice && <p role="status" className="call-note">{snapshot.notice}</p>}
    {audioBlocked && <div className="call-note"><span>Your browser paused the sound.</span><Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={playAudio}><Volume2 />Play call audio</Button></div>}
  </>

  return <>
    <audio ref={audio} autoPlay aria-label="Remote call audio" />
    {((hasCall && !preflight) || (error && !preflight)) && <section aria-label="Current call" className="call-bar" data-incoming={incoming || undefined} data-video={snapshot.mode === "video" || undefined}>
      <div className="call-line">
        {hasCall ? <div className="call-who">
          {face(incoming ? 48 : 36)}
          <div>
            <Link className="call-name" href={`/chat/${snapshot.peer}`}>{peerLabel}</Link>
            <p role="status" aria-live={incoming ? "assertive" : "polite"}>{incoming ? `Incoming ${snapshot.mode === "video" ? "video" : "voice"} call` : <><span data-state={snapshot.phase}>{labels[snapshot.phase]}</span>{snapshot.connectedAt ? <><i> · </i>{duration}</> : null}</>}</p>
          </div>
        </div> : <div className="call-who"><div><p>Calling</p></div></div>}
        <div className="call-actions">
          {incoming && <>
            <CallControl label="Decline" tone="end" onClick={() => void run(() => engine.decline())}><PhoneOff /></CallControl>
            <CallControl label={snapshot.mode === "video" ? "Answer audio" : "Answer"} tone={snapshot.mode === "video" ? undefined : "answer"} onClick={() => void run(() => engine.prepareIncoming("audio"))}><Phone /></CallControl>
            {snapshot.mode === "video" && <CallControl label="Answer video" tone="answer" onClick={() => void run(() => engine.prepareIncoming("video"))}><Video /></CallControl>}
          </>}
          {active && <>
            <MicrophoneControl state={snapshot} onToggle={() => engine.toggleMicrophone()} />
            <CameraControl state={snapshot} onToggle={() => void run(() => engine.toggleCamera())} />
            <CallControl label="Expand call and device settings" onClick={() => setExpanded(true)}><Expand /></CallControl>
          </>}
          {hasCall && !finished && !incoming && <EndControl label={active ? "End call" : "Cancel call"} onEnd={end} />}
          {finished && hasCall && snapshot.peer && <Button type="button" variant="secondary" className="h-11 rounded-full px-4" onClick={retry}><RotateCw />Call again</Button>}
          {finished && <CallControl label="Dismiss call status" onClick={() => { engine.dismiss(); clearError() }}><X /></CallControl>}
        </div>
      </div>
      {incoming && <p className="call-note">Your microphone and camera stay off until you answer.</p>}
      {["incoming", "ringing"].includes(snapshot.phase) && soundStatus !== "ready" && <div className="call-note"><span>{soundStatus === "blocked" ? "Your browser has paused call sounds." : "This browser cannot play call sounds."}</span>{soundStatus === "blocked" && <Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={() => ringer.current?.unlock()}><Volume2 />Enable call sounds</Button>}</div>}
      {notes}
    </section>}

    <Dialog open={preflight} onOpenChange={open => { if (!open) end() }}>
      <DialogContent className="call-ready">
        <DialogHeader><DialogTitle>{snapshot.direction === "incoming" ? "Answer" : "Call"} {peerLabel}</DialogTitle><DialogDescription>No media is sent until {snapshot.direction === "incoming" ? "you accept" : "the call is accepted"}.</DialogDescription></DialogHeader>
        <div className="call-tile" data-live={(snapshot.phase === "preview" && snapshot.cameraEnabled) || undefined}>
          {snapshot.phase === "preview" && snapshot.cameraEnabled ? <StreamVideo stream={snapshot.localStream} label="Your camera preview. Only you can see this" mirror /> : face(88)}
          <div className="call-controls"><MediaControls /></div>
        </div>
        {snapshot.phase === "preparing" ? <p role="status" className="call-wait"><Loader2 className="animate-spin" />Allow your {snapshot.mode === "video" ? "microphone and camera" : "microphone"} if the browser asks.</p> : <div className="call-options"><DeviceRows /></div>}
        {problem && <p role="alert" className="call-note text-destructive">{problem}</p>}
        {snapshot.notice && <p role="status" className="call-note">{snapshot.notice}</p>}
        <p className="call-fine">Encrypted between your devices. The other participant may see your network address. You both need Serotine open during the call.</p>
        <DialogFooter><Button type="button" variant="secondary" onClick={end}>Cancel</Button><Button type="button" disabled={snapshot.phase !== "preview"} onClick={() => void run(() => engine.connectPreview())}>{snapshot.mode === "video" ? <Video /> : <Phone />}{snapshot.direction === "incoming" ? "Accept and connect" : "Start call"}</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={expanded && active} onOpenChange={setExpanded}>
      <DialogContent showCloseButton={false} className="call-stage" data-video={live || undefined} onEscapeKeyDown={event => { if (options && live) { event.preventDefault(); setOptions(false) } }}>
        <DialogHeader><DialogTitle><span className="sr-only">Call with </span>{peerLabel}</DialogTitle><DialogDescription>{labels[snapshot.phase]}{snapshot.connectedAt ? ` · ${duration}` : ""}<span className="sr-only">. Collapse this view to keep chatting.</span></DialogDescription></DialogHeader>
        <div className="call-collapse"><CallControl label="Collapse call" onClick={() => setExpanded(false)}><ChevronDown /></CallControl></div>
        <div className="call-view">
          <figure className="call-tile" data-live={snapshot.remoteCameraEnabled || undefined} data-main>
            {snapshot.remoteCameraEnabled ? <StreamVideo stream={snapshot.remoteStream} label={peerLabel} /> : face(live ? 120 : 104)}
            {live && snapshot.remoteMicrophoneMuted && <figcaption><MicOff /><span>Microphone muted</span></figcaption>}
          </figure>
          {snapshot.cameraEnabled && <div className="call-self"><StreamVideo stream={snapshot.localStream} label="You" mirror /></div>}
        </div>
        <div className="call-notes">{!live && snapshot.remoteMicrophoneMuted && <p className="call-note"><MicOff />Their microphone is muted</p>}{notes}</div>
        <div className="call-controls">
          <MediaControls />
          {live && <CallControl label="Devices and connection" aria-expanded={options} onClick={() => setOptions(value => !value)}><Settings2 /></CallControl>}
          <EndControl label="End call" onEnd={end} />
        </div>
        {(options || !live) && <CallOptions onPrivacy={() => setSettingsOpen(true)}><DeviceRows /><ConnectionDetails connection={snapshot.connection} /></CallOptions>}
      </DialogContent>
    </Dialog>
    <CallSettingsDialog />
  </>
}
