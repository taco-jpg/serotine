"use client"

import { useEffect, useRef, useState } from "react"
import { UserRound } from "@/components/ui/icons"
import type { ProfileMedia } from "@/lib/profile-media"
import type { ProfileValues } from "@/lib/profiles"
import { shortAddress } from "@/lib/identity"

export function ProfileImage({ media, alt, className = "" }: { media: ProfileMedia; alt: string; className?: string }) {
  const node = useRef<HTMLImageElement>(null)
  const [visible, setVisible] = useState(false)
  const [animate, setAnimate] = useState(false)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    setFailed(false)
    const preference = matchMedia("(prefers-reduced-motion: reduce)")
    const update = () => { let enabled; try { enabled = localStorage.getItem("serotine.profile-animation") !== "off" } catch { enabled = false }; setAnimate(enabled && !preference.matches && document.visibilityState === "visible") }
    update(); preference.addEventListener("change", update); window.addEventListener("serotine:profile-animation", update); window.addEventListener("storage", update); document.addEventListener("visibilitychange", update)
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)))
    if (node.current) observer.observe(node.current)
    return () => { observer.disconnect(); preference.removeEventListener("change", update); window.removeEventListener("serotine:profile-animation", update); window.removeEventListener("storage", update); document.removeEventListener("visibilitychange", update) }
  }, [media])
  if (failed) return <span aria-label={`${alt} unavailable`} className={`block bg-muted ${className}`} />
  const useFullImage = !media.animated || (visible && animate)
  // Profile bytes only: no user-supplied URL is ever requested by a viewer.
  return <img ref={node} alt={alt} loading="lazy" decoding="async" src={`data:${useFullImage ? media.mime : "image/png"};base64,${useFullImage ? media.data : media.still}`} onError={() => setFailed(true)} className={`object-cover ${className}`} style={{ objectPosition: `center ${media.position ?? 50}%` }} />
}

// Deep enough that white initials keep 4.5:1 on every one of them.
const TILE_COLORS = ["#4c7650", "#96572f", "#2f7278", "#a3485a", "#79662a", "#456a92", "#7f4f77", "#5b6a60"]
/** Same person or community, same colour, on every device. */
export function tileColor(key: string): string {
  return TILE_COLORS[[...key].reduce((value, letter) => (value * 31 + letter.charCodeAt(0)) >>> 0, 7) % TILE_COLORS.length]
}

export function initialsOf(name = ""): string {
  return name.trim().split(/\s+/u).filter(part => /[\p{L}\p{N}]/u.test(part)).slice(0, 2).map(part => Array.from(part.replace(/^[^\p{L}\p{N}]+/u, ""))[0]).join("").toUpperCase()
}

export function FallbackProfileIcon({ pubKey, name, size = 32 }: { pubKey: string; name?: string; size?: number }) {
  const initials = name?.startsWith(pubKey.slice(0, 6)) ? "" : initialsOf(name)
  return (
    <span aria-hidden="true" className="avatar-tile rounded-full" style={{ width: size, height: size, fontSize: size * .38, "--tile": tileColor(pubKey) } as React.CSSProperties}>
      {initials || <UserRound width={size * .56} height={size * .56} />}
    </span>
  )
}

export function ProfileCard({ values, pubKey, fallbackName }: { values: ProfileValues; pubKey: string; fallbackName?: string }) {
  const background = values.colors?.background
  const light = background ? [1, 3, 5].reduce((sum, index, channel) => sum + parseInt(background.slice(index, index + 2), 16) * [0.299, 0.587, 0.114][channel], 0) > 150 : undefined
  return <article aria-label="Profile card" className="overflow-hidden rounded-xl border border-border bg-card" style={background ? { backgroundColor: background, color: light ? "#111111" : "#ffffff" } : undefined}>
    {values.banner ? <ProfileImage media={values.banner} alt="Profile banner" className="aspect-[3/1] w-full" /> : <div className="h-14 bg-muted/40" />}
    <div className="space-y-3 p-4"><div className="flex items-center gap-3">{values.avatar ? <ProfileImage media={values.avatar} alt="Profile picture" className="size-16 shrink-0 rounded-full" /> : <FallbackProfileIcon pubKey={pubKey} name={values.displayName || fallbackName} size={64} />}<div className="min-w-0"><h3 className="break-words text-lg font-semibold">{values.displayName || fallbackName || shortAddress(pubKey)}</h3><p className="break-all text-xs opacity-75">{shortAddress(pubKey)}</p></div></div>{values.colors && <div className="h-1 rounded-full" style={{ backgroundColor: values.colors.accent }} />}{values.status && <p className="break-words text-sm">{values.status}</p>}{values.bio && <p className="whitespace-pre-wrap break-words text-sm leading-relaxed">{values.bio}</p>}<p className="text-xs opacity-70">Pictures and profile names do not verify identity.</p></div>
  </article>
}
