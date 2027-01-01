"use client"

import { useState } from "react"
import { Loader2, Trash2 } from "@/components/ui/icons"
import { useMessaging } from "@/components/messaging-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Textarea } from "@/components/ui/textarea"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { prepareProfileMedia } from "@/lib/profile-media"
import { PROFILE_FIELDS, PROFILE_LABELS, selectProfileFields, type ProfileField, type ProfileValues } from "@/lib/profiles"
import { ProfileCard } from "./profile-card"

export function ProfileSharingFields({ owner, values, selected, onChange, disabled = false }: { owner: string; values: ProfileValues; selected: ProfileField[]; onChange: (fields: ProfileField[]) => void; disabled?: boolean }) {
  return <section className="set">
    <h3>Share with this friend</h3>
    <div className="ticks">{PROFILE_FIELDS.map(field => <label key={field}><input type="checkbox" checked={selected.includes(field)} disabled={disabled} onChange={event => onChange(event.target.checked ? [...selected, field] : selected.filter(value => value !== field))} />{PROFILE_LABELS[field]}</label>)}</div>
    <p className="help">Only selected fields and their future edits are shared, after both people accept. Sharing expires after six days; review and save these choices to renew it.</p>
    <div>
      <details className="more"><summary>What this friend will see</summary><div><ProfileCard values={selectProfileFields(values, selected)} pubKey={owner} /></div></details>
      <details className="more"><summary>View as a stranger</summary><div><ProfileCard values={{}} pubKey={owner} /></div></details>
      <details className="more"><summary>How sharing works</summary><div><p>Your choices do not change what this friend shares with you. Community membership shares nothing. Direct-only chats pause profile delivery.</p><p>Stopping sharing clears supported connected clients. Offline clients may retain old fields until they reconnect. Saved copies and screenshots cannot be erased remotely.</p></div></details>
    </div>
  </section>
}

export function ProfileSharingDialog({ peer, onClose }: { peer: string; onClose: () => void }) {
  const messaging = useMessaging()
  const [selected, setSelected] = useState(() => messaging.getProfileSharing(peer))
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}><DialogContent className="max-h-[90dvh] overflow-y-auto"><DialogHeader><DialogTitle>Profile sharing</DialogTitle><DialogDescription>Choose exactly what this friend can see.</DialogDescription></DialogHeader><ProfileSharingFields owner={messaging.identity?.publicKey || ""} values={messaging.profile.values} selected={selected} onChange={setSelected} disabled={busy} />{error && <p role="alert">{error}</p>}<DialogFooter><Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button><Button disabled={busy} onClick={async () => { setBusy(true); setError(""); try { await messaging.setProfileSharing(peer, selected); onClose() } catch (cause) { setError(cause instanceof Error ? cause.message : "Sharing could not be saved.") } finally { setBusy(false) } }}>{busy && <Loader2 className="size-4 animate-spin" />}Save sharing</Button></DialogFooter></DialogContent></Dialog>
}

export function ProfileViewDialog({ peer, onClose }: { peer: string; onClose: () => void }) {
  const messaging = useMessaging()
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent><DialogHeader><DialogTitle>Profile</DialogTitle><DialogDescription>Only the fields shared with you appear here.</DialogDescription></DialogHeader><ProfileCard pubKey={peer} values={messaging.getProfile(peer)} fallbackName={messaging.contacts.find(contact => contact.pub === peer)?.alias} /><details className="more"><summary>Verify full address</summary><p className="code">{peer}</p></details></DialogContent></Dialog>
}

/** Spaces alone are not a name, a status or a description. */
function tidy(values: ProfileValues): ProfileValues {
  const next = { ...values }
  for (const key of ["displayName", "status", "bio"] as const) { const text = next[key]?.trim(); if (text) next[key] = text; else delete next[key] }
  return next
}

export function ProfileEditor({ onClose }: { onClose: () => void }) {
  const messaging = useMessaging(), owner = messaging.identity?.publicKey || ""
  const [values, setValues] = useState<ProfileValues>(() => structuredClone(messaging.profile.values))
  const [busy, setBusy] = useState(false), [error, setError] = useState("")
  const [autoplay, setAutoplay] = useState(() => { try { return localStorage.getItem("serotine.profile-animation") !== "off" } catch { return false } })
  const [leaving, setLeaving] = useState(false)
  // Both colours are always saved together. Picking only an accent keeps the card as it looks here.
  const [plain] = useState(() => document.documentElement.classList.contains("dark") ? "#18181b" : "#f4f4f5")
  const dismiss = () => { if (leaving || JSON.stringify(values) === JSON.stringify(messaging.profile.values)) onClose(); else setLeaving(true) }
  const update = <K extends keyof ProfileValues>(key: K, value?: ProfileValues[K]) => setValues(prior => { const next = { ...prior }; if (value === undefined || value === "") delete next[key]; else next[key] = value; return next })
  return <Dialog open onOpenChange={open => { if (!open && !busy) dismiss() }}><DialogContent className="dialog-wide max-h-[90dvh] overflow-y-auto sm:max-w-2xl"><DialogHeader><DialogTitle>Edit profile</DialogTitle><DialogDescription>Every field stays private until you choose friends and fields to share.</DialogDescription></DialogHeader>
    <div className="profile-form">
      <div className="stack content-start">
        <div>{(["avatar", "banner"] as const).map(field => <div key={field}>
          <div className="setting"><span>{PROFILE_LABELS[field]}</span>
            {values[field] && <button type="button" className="round" disabled={busy} aria-label={`Remove ${field === "avatar" ? "picture" : "banner"}`} title={`Remove ${field === "avatar" ? "picture" : "banner"}`} onClick={() => update(field)}><Trash2 /></button>}
            <span className="pick-file"><span aria-hidden="true">{values[field] ? "Replace" : "Choose"}</span><input id={`profile-${field}`} aria-label={PROFILE_LABELS[field]} aria-describedby="profile-media-help" type="file" accept="image/png,image/jpeg,image/webp,image/gif" disabled={busy} onChange={async event => { const file = event.target.files?.[0]; event.target.value = ""; if (!file) return; setBusy(true); setError(""); try { update(field, await prepareProfileMedia(file, field)) } catch (cause) { setError(cause instanceof Error ? cause.message : "This image could not be processed.") } finally { setBusy(false) } }} /></span>
          </div>
          {values[field] && <label className="help block">Crop position<input type="range" min="0" max="100" value={values[field]?.position ?? 50} onChange={event => update(field, { ...values[field]!, position: Number(event.target.value) })} /></label>}
        </div>)}
          <p id="profile-media-help" className="help mt-1">PNG, JPEG, WebP or GIF, up to 4 MB. GIFs up to 80 frames or 20 seconds.</p>
        </div>
        <label className="field"><span>Display name</span><Input maxLength={60} value={values.displayName || ""} disabled={busy} onChange={event => update("displayName", event.target.value)} /></label>
        <label className="field"><span>Status</span><Input maxLength={100} value={values.status || ""} placeholder="Text or emoji; not online presence" disabled={busy} onChange={event => update("status", event.target.value)} /></label>
        <label className="field"><span>About me</span><Textarea maxLength={500} value={values.bio || ""} disabled={busy} onChange={event => update("bio", event.target.value)} /></label>
        <div className="setting !min-h-9 flex-wrap">{(["accent", "background"] as const).map(color => <label key={color} className="flex !flex-none cursor-pointer items-center gap-2.5 capitalize"><input aria-label={`Profile ${color} color`} type="color" value={values.colors?.[color] || (color === "accent" ? "#1d4ed8" : plain)} disabled={busy} onChange={event => update("colors", { accent: values.colors?.accent || "#1d4ed8", background: values.colors?.background || plain, [color]: event.target.value })} />{color}</label>)}{values.colors && <Button variant="ghost" size="sm" className="-my-1 ml-auto" onClick={() => update("colors")}>Remove colors</Button>}</div>
      </div>
      <div className="set content-start">
        <ProfileCard values={values} pubKey={owner} />
        <p className="help">Changes reach only friends who already have permission for those fields. Local contact nicknames stay separate.</p>
        <label className="setting"><span>Play profile animations<small>Reduced-motion preferences always take priority.</small></span><input type="checkbox" className="switch" checked={autoplay} onChange={event => { const enabled = event.target.checked; try { localStorage.setItem("serotine.profile-animation", enabled ? "on" : "off"); setAutoplay(enabled); window.dispatchEvent(new Event("serotine:profile-animation")) } catch { setError("Animation preference could not be saved.") } }} /></label>
      </div>
    </div>{error && <p role="alert">{error}</p>}{leaving && <p role="alert">Your changes are not saved yet.</p>}<DialogFooter>{leaving ? <Button variant="secondary" onClick={onClose}>Discard changes</Button> : <Button variant="secondary" disabled={busy} onClick={onClose}>Cancel</Button>}<Button disabled={busy} onClick={async () => { setBusy(true); setError(""); setLeaving(false); try { await messaging.saveProfile(tidy(values)); onClose() } catch (cause) { setError(cause instanceof Error ? cause.message : "Your profile could not be saved.") } finally { setBusy(false) } }}>{busy && <Loader2 className="size-4 animate-spin" />}Save profile</Button></DialogFooter></DialogContent></Dialog>
}
