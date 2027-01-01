"use client"

import { useEffect, useRef, useState, type ReactNode } from "react"
import { Pause, Play } from "@/components/ui/icons"

const BARS = 44
// Voice notes are at most five minutes of low-bitrate speech. Longer audio gets a plain line.
const MAX_WAVEFORM_BYTES = 4 * 1024 * 1024
const cache = new Map<string, { levels: number[]; seconds: number }>()
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`

/** The length and loudness of the recording itself, never a decorative pattern. */
async function measure(blob: Blob) {
  // Decoding does not play anything, and 8 kHz is ample to measure loudness.
  const audio = await new OfflineAudioContext(1, 1, 8000).decodeAudioData(await blob.arrayBuffer())
  const samples = audio.getChannelData(0), width = Math.max(1, Math.floor(samples.length / BARS))
  const levels = Array.from({ length: BARS }, (_, bar) => {
    let sum = 0
    for (let index = bar * width; index < (bar + 1) * width; index++) sum += (samples[index] || 0) ** 2
    return Math.sqrt(sum / width)
  })
  const loudest = Math.max(...levels, .001)
  return { levels: levels.map(level => Math.max(.08, Math.min(1, (level / loudest) ** .7))), seconds: audio.duration }
}

/** Compact playback for voice notes and audio files, around the element that really plays. */
export function AudioPlayer({ blob, cacheKey, duration = 0, voice, children }: {
  blob?: Blob; cacheKey: string; duration?: number; voice: boolean; children: ReactNode
}) {
  const root = useRef<HTMLDivElement>(null)
  const [playing, setPlaying] = useState(false)
  const [position, setPosition] = useState(0)
  const [length, setLength] = useState(() => duration || cache.get(cacheKey)?.seconds || 0)
  const [speed, setSpeed] = useState(1)
  const [levels, setLevels] = useState(() => cache.get(cacheKey)?.levels)
  const audio = () => root.current?.querySelector("audio")

  useEffect(() => {
    if (!voice || !blob || blob.size > MAX_WAVEFORM_BYTES || cache.has(cacheKey) || typeof OfflineAudioContext === "undefined") return
    let disposed = false
    measure(blob).then(result => { cache.set(cacheKey, result); if (!disposed) { setLevels(result.levels); setLength(current => current || result.seconds) } }).catch(() => { /* The line below still shows progress. */ })
    return () => { disposed = true }
  }, [blob, cacheKey, voice])

  useEffect(() => {
    const element = audio()
    if (!element) return
    let frame = 0
    const follow = () => { setPosition(element.currentTime); if (!element.paused) frame = requestAnimationFrame(follow) }
    // Recordings made in a browser often carry no length until they have been read to the end.
    const measureLength = () => { if (Number.isFinite(element.duration) && element.duration > 0) setLength(element.duration) }
    const play = () => {
      // One recording at a time. The people in a running call are live streams and stay audible.
      for (const other of document.querySelectorAll<HTMLMediaElement>("audio, video")) if (other !== element && !other.srcObject) other.pause()
      setPlaying(true); follow()
    }
    const stop = () => { setPlaying(false); cancelAnimationFrame(frame); setPosition(element.ended ? 0 : element.currentTime) }
    measureLength()
    element.addEventListener("play", play); element.addEventListener("pause", stop); element.addEventListener("ended", stop)
    element.addEventListener("seeked", follow); element.addEventListener("durationchange", measureLength)
    return () => {
      cancelAnimationFrame(frame)
      element.removeEventListener("play", play); element.removeEventListener("pause", stop); element.removeEventListener("ended", stop)
      element.removeEventListener("seeked", follow); element.removeEventListener("durationchange", measureLength)
    }
  }, [cacheKey])

  const total = Math.max(length, position), played = total ? position / total : 0
  const name = voice ? "voice message" : "audio"
  return <div ref={root} className="audio-player">
    {children}
    <button type="button" className="audio-play" aria-label={`${playing ? "Pause" : "Play"} ${name}`} onClick={() => { const element = audio(); if (element) { if (element.paused) void element.play().catch(() => {}); else element.pause() } }}>{playing ? <Pause /> : <Play />}</button>
    <div className="audio-track">
      {levels ? <svg viewBox={`0 0 ${BARS * 4 - 2} 26`} preserveAspectRatio="none" aria-hidden="true">{levels.map((level, bar) => <rect key={bar} x={bar * 4} y={13 - level * 13} width="2" height={level * 26} rx="1" data-played={(bar + .5) / BARS <= played || undefined} />)}</svg>
        : <span aria-hidden="true" className="audio-line"><span style={{ width: `${played * 100}%` }} /></span>}
      <input type="range" min={0} max={total || 1} step="any" value={position} disabled={!total} aria-label={`Position in ${name}`} aria-valuetext={`${clock(position)} of ${clock(total)}`} onChange={event => { const element = audio(); if (element) { element.currentTime = Number(event.target.value); setPosition(element.currentTime) } }} />
    </div>
    <div className="audio-info">
      <span>{clock(playing || position ? position : total)}</span>
      {(playing || speed !== 1) && <button type="button" aria-label={`Playback speed ${speed}×`} onClick={() => { const next = speed === 1 ? 1.5 : speed === 1.5 ? 2 : 1, element = audio(); if (element) element.playbackRate = next; setSpeed(next) }}>{speed}×</button>}
    </div>
  </div>
}
