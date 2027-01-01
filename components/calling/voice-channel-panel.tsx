"use client"

import type { ReactNode } from "react"
import { Mic, MicOff, PhoneOff, Settings2, Video, Volume2 } from "@/components/ui/icons"
import { useCalling } from "@/components/calling-provider"
import { directCallActive, roomCallActive } from "@/components/calling/room-call-actions"
import { Button } from "@/components/ui/button"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { communityStateSnapshot } from "@/lib/community-protocol"
import type { CommunityChannel, CommunityRecord } from "@/lib/community-types"

export function VoiceChannelPanel({ community, channel, disabled, restriction, me = "", header, mark, pill }: { community: CommunityRecord; channel: CommunityChannel; disabled?: boolean; restriction?: string; me?: string; header?: ReactNode; mark?: ReactNode; pill?: ReactNode }) {
  const { roomEngine, roomSnapshot, snapshot, run, setSettingsOpen } = useCalling()
  const active = roomCallActive(roomSnapshot?.phase)
  const target = roomSnapshot?.target
  const here = active && target?.kind === "channel" && target.community.id === community.id && target.channelId === channel.id
  const occupied = active || directCallActive(snapshot?.phase)
  const unavailable = disabled || !roomEngine || !roomSnapshot?.supported || occupied
  const join = () => { if (roomEngine) void run(() => roomEngine.prepare({ kind: "channel", community: communityStateSnapshot(community), channelId: channel.id }, "audio")) }
  const inside = here && roomSnapshot && ["joining", "joined"].includes(roomSnapshot.phase)
  return <section aria-label={`Voice channel ${channel.name}`} className="thread">
    {header}
    <div className="thread-scroll">
      {pill}
      <div className="voice-room">
        <div className="thread-intro">
          {mark}
          <div className="thread-name">{channel.name}</div>
          <p>{inside ? "The call stays open while you browse channels." : "Live audio for up to 8 people. Nobody is rung when you join."}</p>
        </div>
        {inside && <section className="voice-people" aria-label={`In this channel, ${roomSnapshot.participants.length + 1} of 8`}>
          <h3>In this channel<span>{roomSnapshot.participants.length + 1}/8</span></h3>
          <ul>
            <li>{me && <IdentityIcon pubKey={me} size={36} />}<p><span>You</span></p>{roomSnapshot.cameraEnabled && <Video aria-label="Camera on" />}{roomSnapshot.microphoneMuted ? <MicOff aria-label="Microphone muted" /> : <Mic aria-label="Microphone on" />}</li>
            {roomSnapshot.participants.map(participant => <li key={`${participant.publicKey}:${participant.sessionId}`}><IdentityIcon pubKey={participant.publicKey} name={participant.label} size={36} /><p><span>{participant.label}</span><span>{participant.phase === "connected" ? "Connected" : participant.phase === "reconnecting" ? "Reconnecting…" : participant.phase === "failed" ? "Connection failed" : "Connecting…"}</span></p>{participant.cameraEnabled && <Video aria-label="Camera on" />}{participant.microphoneMuted ? <MicOff aria-label="Microphone muted" /> : <Mic aria-label="Microphone on" />}</li>)}
          </ul>
        </section>}
        <div className="voice-actions">
          {inside ? <Button type="button" variant="destructive" size="lg" className="rounded-full max-md:h-11 pointer-coarse:h-11" onClick={() => { if (roomEngine) void run(() => roomEngine.leave()) }}><PhoneOff />Leave voice channel</Button> : <Button type="button" size="lg" className="rounded-full max-md:h-11 pointer-coarse:h-11" disabled={unavailable} onClick={join}><Volume2 />Join voice channel</Button>}
          <button type="button" className="thread-action" aria-label="Call settings" title="Call settings" onClick={() => setSettingsOpen(true)}><Settings2 /></button>
        </div>
        {disabled && <p role="status" className="voice-note">{restriction || "You need current channel access to join this voice channel."}</p>}
        {!disabled && !roomSnapshot?.supported && <p role="status" className="voice-note">This browser does not support calling.</p>}
        {!disabled && occupied && !here && <p role="status" className="voice-note">Leave your current call before joining this channel.</p>}
      </div>
    </div>
  </section>
}
