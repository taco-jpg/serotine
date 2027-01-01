"use client"

import { BookmarkFilled, Users } from "@/components/ui/icons"
import { initialsOf, ProfileImage, tileColor } from "@/components/profile/profile-card"
import { useOptionalMessaging } from "@/components/messaging-provider"

/** Groups have no photo of their own, so show who is in them: one half and two quarters of the
 * same circle everyone else gets. People with a photo come first. */
export function GroupAvatar({ members, displayName, size = 44 }: { members: string[]; displayName?: (pub: string) => string; size?: number }) {
  const messaging = useOptionalMessaging()
  const photo = (pub: string) => messaging?.getProfile(pub).avatar
  const shown = [...members].sort((a, b) => Number(!!photo(b)) - Number(!!photo(a))).slice(0, 3)
  if (shown.length < 2) return <span aria-hidden="true" className="avatar-tile avatar-neutral rounded-full" style={{ width: size, height: size }}><Users width={size * .5} height={size * .5} /></span>
  return <span aria-hidden="true" className="avatar-group" data-count={shown.length} style={{ width: size, height: size, fontSize: size * (shown.length === 2 ? .3 : .24) }}>
    {shown.map((pub, index) => {
      const media = photo(pub)
      return media ? <ProfileImage key={pub} media={media} alt="" className="size-full" />
        : <span key={pub} className="avatar-tile" style={{ "--tile": tileColor(pub), fontSize: index === 0 ? size * .32 : undefined } as React.CSSProperties}>{Array.from(initialsOf(displayName?.(pub)))[0]}</span>
    })}
  </span>
}

/** Places are square, people are round. */
export function CommunityAvatar({ id, name, size = 44 }: { id: string; name: string; size?: number }) {
  return <span role="img" aria-label="Community" className="avatar-tile" style={{ width: size, height: size, fontSize: size * .38, borderRadius: size * .28, "--tile": tileColor(id) } as React.CSSProperties}>{initialsOf(name) || "#"}</span>
}

export function NoteAvatar({ size = 44 }: { size?: number }) {
  return <span aria-hidden="true" className="avatar-tile avatar-neutral rounded-full" style={{ width: size, height: size }}><BookmarkFilled width={size * .46} height={size * .46} /></span>
}
