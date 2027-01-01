"use client"

import type { ComponentProps, CSSProperties, ReactNode } from "react"
import { Camera, Mic, MicOff, PhoneOff, Settings2, Video, VideoOff } from "@/components/ui/icons"

/** The one round button of every call. What is switched on, or muted, is filled in and changes its icon. */
export function CallControl({ label, tone, children, ...props }: ComponentProps<"button"> & { label: string; tone?: "end" | "answer" }) {
  return <button type="button" className="call-control" data-tone={tone} aria-label={label} title={label} {...props}>{children}</button>
}

type Media = { microphoneMuted: boolean; cameraEnabled: boolean }

export function MicrophoneControl({ state, disabled, onToggle }: { state: Media; disabled?: boolean; onToggle: () => void }) {
  return <CallControl label={state.microphoneMuted ? "Unmute microphone" : "Mute microphone"} aria-pressed={state.microphoneMuted} disabled={disabled} onClick={onToggle}>{state.microphoneMuted ? <MicOff /> : <Mic />}</CallControl>
}

export function CameraControl({ state, disabled, onToggle }: { state: Media; disabled?: boolean; onToggle: () => void }) {
  return <CallControl label={state.cameraEnabled ? "Turn camera off" : "Turn camera on"} aria-pressed={state.cameraEnabled} disabled={disabled} onClick={onToggle}>{state.cameraEnabled ? <Video /> : <VideoOff />}</CallControl>
}

export function SwitchCameraControl({ disabled, onSwitch }: { disabled?: boolean; onSwitch: () => void }) {
  return <CallControl label="Switch camera" disabled={disabled} onClick={onSwitch}><Camera /></CallControl>
}

export function EndControl({ label, onEnd }: { label: string; onEnd: () => void }) {
  return <CallControl label={label} tone="end" onClick={onEnd}><PhoneOff /></CallControl>
}

/** A microphone or camera, on one quiet row. */
export function DeviceRow({ id, label, fallback, value, devices, disabled, onSelect }: { id: string; label: string; fallback: string; value: string; devices: MediaDeviceInfo[]; disabled?: boolean; onSelect: (deviceId: string) => void }) {
  return <div className="details-row">
    {label === "Camera" ? <Video /> : <Mic />}
    <label htmlFor={id}>{label}</label>
    <select id={id} value={value} disabled={disabled} onChange={event => onSelect(event.target.value)}>
      <option value="">Default</option>
      {devices.map((device, index) => <option key={device.deviceId || index} value={device.deviceId}>{device.label || `${fallback} ${index + 1}`}</option>)}
    </select>
  </div>
}

/** Everything about a running call that is not a button: devices, the route it takes, privacy. */
export function CallOptions({ children, onPrivacy }: { children: ReactNode; onPrivacy: () => void }) {
  return <div className="call-options">
    {children}
    <button type="button" className="details-row" onClick={onPrivacy}><Settings2 /><span>Call privacy and notifications</span></button>
  </div>
}

/** Columns and rows that show `count` people at the largest even size, in a wide and in a tall window. */
export function gridStyle(count: number) {
  const wide = count <= 1 ? 1 : count <= 4 ? 2 : count <= 6 ? 3 : 4, tall = count <= 2 ? 1 : 2
  return { "--wide": wide, "--wide-rows": Math.ceil(count / wide), "--tall": tall, "--tall-rows": Math.ceil(count / tall) } as CSSProperties
}

export function durationLabel(started: number | null, now: number) {
  const seconds = started ? Math.max(0, Math.floor((now - started) / 1000)) : 0
  const pad = (value: number) => String(value).padStart(2, "0")
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? `${minutes}:${pad(seconds % 60)}` : `${Math.floor(minutes / 60)}:${pad(minutes % 60)}:${pad(seconds % 60)}`
}
