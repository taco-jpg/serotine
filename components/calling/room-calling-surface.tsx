"use client"

import Link from "next/link"
import { ConnectionDetails } from "./connection-details"
import { useCallback, useEffect, useRef, useState } from "react"
import { ChevronDown, Expand, Link2, Loader2, MicOff, Phone, RotateCw, Settings2, Volume2, X } from "@/components/ui/icons"
import { CommunityAvatar, GroupAvatar } from "@/components/ui/avatars"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { CallControl, CallOptions, CameraControl, DeviceRow, durationLabel, EndControl, gridStyle, MicrophoneControl, SwitchCameraControl } from "./call-parts"
import { useCalling } from "@/components/calling-provider"
import { roomCallActive } from "@/components/calling/room-call-actions"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"

const phaseLabels: Record<string, string> = { idle: "Ready", preparing: "Preparing devices", preview: "Review your devices", joining: "Joining call", joined: "In call", ended: "You left the call", failed: "Call failed" }
const participantLabels: Record<string, string> = { connecting: "Connecting", connected: "Connected", reconnecting: "Reconnecting", failed: "Connection failed" }

function RoomAudio({ stream, label, participantId, elements, onBlocked }: { stream: MediaStream | null; label: string; participantId: string; elements: Map<string, HTMLAudioElement>; onBlocked: (id: string, blocked: boolean) => void }) {
  const ref = useRef<HTMLAudioElement>(null)
  const [blocked, setBlocked] = useState(false)
  const play = () => { const node = ref.current; if (node?.srcObject) void node.play().then(() => setBlocked(false)).catch(() => setBlocked(true)) }
  useEffect(() => { onBlocked(participantId, blocked) }, [participantId, blocked, onBlocked])
  useEffect(() => {
    const node = ref.current
    if (!node) return
    elements.set(participantId, node)
    node.srcObject = stream
    setBlocked(false)
    const start = () => { if (stream?.getAudioTracks().length) void node.play().then(() => setBlocked(false)).catch(() => setBlocked(true)) }
    start()
    stream?.addEventListener("addtrack", start)
    return () => { stream?.removeEventListener("addtrack", start); node.srcObject = null; elements.delete(participantId); onBlocked(participantId, false) }
  }, [stream, participantId, elements, onBlocked])
  return <><audio ref={ref} autoPlay onPlay={() => setBlocked(false)} aria-label={`Call audio from ${label}`} />{blocked && <div role="status" className="call-note"><span>Your browser paused audio from {label}.</span><Button type="button" variant="secondary" size="sm" className="rounded-full" aria-label={`Play audio from ${label}`} onClick={play}><Volume2 />Play audio</Button></div>}</>
}

function RoomVideo({ stream, label, mirror }: { stream: MediaStream | null; label: string; mirror?: boolean }) {
  const ref = useRef<HTMLVideoElement>(null)
  const [blocked, setBlocked] = useState(false)
  const play = () => { const node = ref.current; if (node?.srcObject) void node.play().then(() => setBlocked(false)).catch(() => setBlocked(true)) }
  useEffect(() => {
    const node = ref.current
    if (!node) return
    node.srcObject = stream
    setBlocked(false)
    const start = () => { if (stream?.getVideoTracks().length) void node.play().then(() => setBlocked(false)).catch(() => setBlocked(true)) }
    start()
    stream?.addEventListener("addtrack", start)
    return () => { stream?.removeEventListener("addtrack", start); node.srcObject = null }
  }, [stream])
  return <>
    <video ref={ref} autoPlay muted playsInline aria-label={`${label} video`} className={mirror ? "-scale-x-100" : undefined} />
    {blocked && <div className="call-paused"><p role="status">Your browser paused this video.</p><Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={play}>Play video</Button></div>}
  </>
}

function ParticipantTile({ stream, pubKey, label, microphoneMuted, cameraEnabled, status, error, local, voiceOnly, size = 72 }: { stream: MediaStream | null; pubKey: string; label: string; microphoneMuted: boolean; cameraEnabled: boolean; status?: string | null; error?: string | null; local?: boolean; voiceOnly?: boolean; size?: number }) {
  const live = !voiceOnly && cameraEnabled
  return <figure className="call-tile" data-live={live || undefined}>
    {live ? <RoomVideo stream={stream} label={label} mirror={local} /> : <IdentityIcon pubKey={pubKey} name={label} size={size} />}
    <figcaption>{microphoneMuted ? <MicOff aria-label="Microphone muted" /> : <span className="sr-only">Microphone on</span>}<span>{label}</span>{status && <small>{status}</small>}</figcaption>
    {error && <p role="status" className="call-tile-error">{error}</p>}
  </figure>
}

function RoomMediaControls() {
  const { roomEngine: engine, roomSnapshot: snapshot, run } = useCalling()
  if (!engine || !snapshot) return null
  const disabled = !["preview", "joining", "joined"].includes(snapshot.phase)
  const voiceOnly = snapshot.target?.kind === "channel"
  return <>
    <MicrophoneControl state={snapshot} disabled={disabled} onToggle={() => engine.toggleMicrophone()} />
    {!voiceOnly && <CameraControl state={snapshot} disabled={disabled} onToggle={() => void run(() => engine.toggleCamera())} />}
    {!voiceOnly && snapshot.cameraEnabled && <SwitchCameraControl disabled={disabled} onSwitch={() => void run(() => engine.switchCamera())} />}
  </>
}

function RoomDeviceRows() {
  const { roomEngine: engine, roomSnapshot: snapshot, run } = useCalling()
  if (!engine || !snapshot) return null
  const disabled = !["preview", "joining", "joined"].includes(snapshot.phase)
  const microphones = snapshot.devices.filter(device => device.kind === "audioinput")
  const cameras = snapshot.devices.filter(device => device.kind === "videoinput")
  return <>
    {microphones.length > 0 && <DeviceRow id="room-call-microphone" label="Microphone" fallback="Microphone" value={snapshot.microphoneId} devices={microphones} disabled={disabled} onSelect={id => void run(() => engine.selectMicrophone(id))} />}
    {snapshot.target?.kind !== "channel" && snapshot.cameraEnabled && cameras.length > 0 && <DeviceRow id="room-call-camera" label="Camera" fallback="Camera" value={snapshot.cameraId} devices={cameras} disabled={disabled} onSelect={id => void run(() => engine.selectCamera(id))} />}
  </>
}

export function RoomCallingSurface() {
  const profiles = useMessaging()
  const profileLabel = (pub: string, fallback: string) => profiles.contacts.find(contact => contact.pub === pub)?.alias || profiles.getProfile(pub).displayName || fallback
  const { roomEngine: engine, roomSnapshot: snapshot, error, clearError, run, setSettingsOpen } = useCalling()
  const [expanded, setExpanded] = useState(false)
  const [options, setOptions] = useState(false)
  const wasActive = useRef(false)
  const [now, setNow] = useState(0)
  const audioElements = useRef(new Map<string, HTMLAudioElement>())
  const [audioBlocked, setAudioBlocked] = useState<Record<string, boolean>>({})
  const reportAudioBlocked = useCallback((id: string, blocked: boolean) => setAudioBlocked(previous => previous[id] === blocked ? previous : { ...previous, [id]: blocked }), [])
  useEffect(() => {
    if (!snapshot?.joinedAt || snapshot.phase !== "joined") return
    setNow(Date.now())
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [snapshot?.joinedAt, snapshot?.phase])
  useEffect(() => { if (!roomCallActive(snapshot?.phase)) setExpanded(false) }, [snapshot?.phase])
  useEffect(() => { if (!expanded) setOptions(false) }, [expanded])
  // A video call opens on its pictures once. After that it stays wherever it was put.
  const running = snapshot?.phase === "joining" || snapshot?.phase === "joined"
  const opensWithVideo = running && snapshot?.mode === "video" && snapshot.cameraEnabled
  useEffect(() => {
    if (opensWithVideo && !wasActive.current) setExpanded(true)
    wasActive.current = running
  }, [running, opensWithVideo])
  if (!engine || !snapshot || snapshot.phase === "idle") return null
  const preflight = snapshot.phase === "preparing" || snapshot.phase === "preview"
  const active = running
  const finished = !roomCallActive(snapshot.phase)
  const target = snapshot.target
  const voiceOnly = target?.kind === "channel"
  const href = target?.kind === "group" ? `/chat/${target.group.id}` : target?.kind === "channel" ? `/chat/communities#${new URLSearchParams({ id: target.community.id, channel: target.channelId })}` : null
  const duration = durationLabel(snapshot.joinedAt, now)
  const count = snapshot.participants.length + 1
  const retry = () => { if (target) void run(() => engine.prepare(target, snapshot.mode)) }
  const blockedAudio = snapshot.participants.some(participant => audioBlocked[`${participant.publicKey}:${participant.sessionId}`])
  const playAudio = () => { for (const [id, node] of audioElements.current) void node.play().then(() => reportAudioBlocked(id, false)).catch(() => reportAudioBlocked(id, true)) }

  const self = profiles.identity?.publicKey || ""
  const live = !voiceOnly && (snapshot.cameraEnabled || snapshot.participants.some(participant => participant.cameraEnabled))
  const problem = error || snapshot.error
  const connected = snapshot.participants.filter(participant => participant.connection)
  const leave = () => void run(() => engine.leave())
  const mark = (size: number) => target?.kind === "group" ? <GroupAvatar members={target.group.members.filter(pub => pub !== self)} displayName={pub => profileLabel(pub, "")} size={size} />
    : target?.kind === "channel" ? <CommunityAvatar id={target.community.id} name={target.community.name} size={size} /> : <GroupAvatar members={[]} size={size} />

  return <>
    {!preflight && <section aria-label="Current group call" className="call-bar">
      <div className="call-line">
        <div className="call-who">
          {mark(36)}
          <div>
            {href ? <Link href={href} className="call-name">{snapshot.targetLabel}</Link> : <span className="call-name">{snapshot.targetLabel || "Group call"}</span>}
            <p role="status"><span data-state={snapshot.phase === "joined" ? "connected" : snapshot.phase}>{phaseLabels[snapshot.phase]}</span>{snapshot.phase === "joined" ? <><i> · </i>{count}/8<span className="call-unit"> people</span> · {duration}</> : null}</p>
          </div>
        </div>
        <div className="call-actions">
          {active && <>
            <MicrophoneControl state={snapshot} onToggle={() => engine.toggleMicrophone()} />
            {!voiceOnly && <CameraControl state={snapshot} onToggle={() => void run(() => engine.toggleCamera())} />}
            <CallControl label="Show call participants and devices" onClick={() => setExpanded(true)}><Expand /></CallControl>
          </>}
          {!finished && <EndControl label={active ? "Leave call" : "Cancel joining call"} onEnd={leave} />}
          {finished && target && <Button type="button" variant="secondary" className="h-11 rounded-full px-4" onClick={retry}><RotateCw />Rejoin</Button>}
          {finished && <CallControl label="Dismiss group call" onClick={() => { engine.dismiss(); clearError() }}><X /></CallControl>}
        </div>
      </div>
      {snapshot.notice && <p role="status" className="call-note">{snapshot.notice}</p>}
      {problem && <p role="alert" className="call-note text-destructive">{problem}</p>}
      {snapshot.participants.map(participant => <RoomAudio key={`${participant.publicKey}:${participant.sessionId}`} participantId={`${participant.publicKey}:${participant.sessionId}`} stream={participant.stream} label={profileLabel(participant.publicKey, participant.label)} elements={audioElements.current} onBlocked={reportAudioBlocked} />)}
    </section>}

    <Dialog open={preflight} onOpenChange={open => { if (!open) leave() }}>
      <DialogContent className="call-ready">
        <DialogHeader><DialogTitle>Join {snapshot.targetLabel}</DialogTitle><DialogDescription>Nobody hears {voiceOnly ? "" : "or sees "}you until you join.</DialogDescription></DialogHeader>
        <div className="call-tile" data-live={(snapshot.phase === "preview" && snapshot.cameraEnabled && !voiceOnly) || undefined}>
          {snapshot.phase === "preview" && snapshot.cameraEnabled && !voiceOnly ? <RoomVideo stream={snapshot.localStream} label="Your camera preview. Only you can see this" mirror /> : <IdentityIcon pubKey={self} name="You" size={88} />}
          <div className="call-controls"><RoomMediaControls /></div>
        </div>
        {snapshot.phase === "preparing" ? <p role="status" className="call-wait"><Loader2 className="animate-spin" />Allow your microphone{snapshot.mode === "video" ? " and camera" : ""} if the browser asks.</p> : <div className="call-options"><RoomDeviceRows /></div>}
        {snapshot.notice && <p role="status" className="call-note">{snapshot.notice}</p>}
        {problem && <p role="alert" className="call-note text-destructive">{problem}</p>}
        <p className="call-fine">Audio and video stay encrypted between your devices. Calls connect directly or through Cloudflare TURN, and other participants may see your network address. Up to 8 people can join. Joining does not ring anyone.</p>
        <DialogFooter><Button type="button" variant="secondary" onClick={leave}>Cancel</Button><Button type="button" disabled={snapshot.phase !== "preview"} onClick={() => void run(() => engine.joinPreview())}><Phone />Join call</Button></DialogFooter>
      </DialogContent>
    </Dialog>

    <Dialog open={expanded && active} onOpenChange={setExpanded}>
      <DialogContent showCloseButton={false} className="call-stage" data-room data-video={live || undefined} onEscapeKeyDown={event => { if (options && live) { event.preventDefault(); setOptions(false) } }}>
        <DialogHeader><DialogTitle>{snapshot.targetLabel}</DialogTitle><DialogDescription>{count}/8 participants · {duration}<span className="sr-only">. Collapse this view to keep chatting.</span></DialogDescription></DialogHeader>
        <div className="call-collapse"><CallControl label="Collapse call" onClick={() => setExpanded(false)}><ChevronDown /></CallControl></div>
        <div className="call-view call-grid" style={gridStyle(count)}>
          <ParticipantTile stream={snapshot.localStream} pubKey={self} label="You" microphoneMuted={snapshot.microphoneMuted} cameraEnabled={snapshot.cameraEnabled} status={snapshot.phase === "joining" ? "Joining" : null} local voiceOnly={voiceOnly} />
          {snapshot.participants.map(participant => <ParticipantTile key={`${participant.publicKey}:${participant.sessionId}`} stream={participant.stream} pubKey={participant.publicKey} label={profileLabel(participant.publicKey, participant.label)} microphoneMuted={participant.microphoneMuted} cameraEnabled={participant.cameraEnabled} status={participant.phase === "connected" ? null : participantLabels[participant.phase]} error={participant.error} voiceOnly={voiceOnly} />)}
        </div>
        <div className="call-notes">
          {snapshot.participants.length === 0 && snapshot.phase === "joined" && <p role="status" className="call-note">You are the first here. Others can join from the {voiceOnly ? "voice channel" : "group’s call menu"}.</p>}
          {blockedAudio && <div className="call-note"><span role="status">Your browser paused call audio.</span><Button type="button" variant="secondary" size="sm" className="rounded-full" onClick={playAudio}><Volume2 />Play call audio</Button></div>}
          {snapshot.notice && <p role="status" className="call-note">{snapshot.notice}</p>}
          {problem && <p role="alert" className="call-note text-destructive">{problem}</p>}
        </div>
        <div className="call-controls">
          <RoomMediaControls />
          {live && <CallControl label="Devices and connection" aria-expanded={options} onClick={() => setOptions(value => !value)}><Settings2 /></CallControl>}
          <EndControl label="Leave call" onEnd={leave} />
        </div>
        {(options || !live) && <CallOptions onPrivacy={() => setSettingsOpen(true)}><RoomDeviceRows />{connected.length > 0 && <details className="call-connection"><summary><Link2 /><span>Connections</span><span>{connected.length}</span></summary>{connected.map(participant => <ConnectionDetails key={`${participant.publicKey}:${participant.sessionId}`} connection={participant.connection} label={profileLabel(participant.publicKey, participant.label)} />)}</details>}</CallOptions>}
      </DialogContent>
    </Dialog>
  </>
}
