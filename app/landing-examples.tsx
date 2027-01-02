"use client"

import { useEffect, useRef, useState, type CSSProperties, type FormEvent, type KeyboardEvent, type PointerEvent, type ReactNode } from "react"
import { AppLogo } from "@/components/ui/app-logo"
import { Pawn } from "@/components/ui/figure"
import { FileTile } from "@/components/ui/file-tile"
import { ArrowUp, CheckSmall, ChevronLeft, Lock, Mic, Phone, PhoneOff, PollSmall, Search, Ticks } from "@/components/ui/icons"
import { Button } from "@/components/ui/button"
import { toHex } from "./landing-seal"
import { useHydrated, useSeal } from "./landing-client"
import styles from "./landing.module.css"

/* ── Change a byte ──────────────────────────────────────────────────────────── */

/** The row length that leaves the last row fullest. */
function fullest(count: number, least: number, most: number) {
  let best = least
  for (let row = least; row <= most; row++) if ((count % row || row) / row > (count % best || best) / best) best = row
  return best
}

/** How far a byte's pin can travel: a little up against its spring, or down. */
const UP = 26, DOWN = 42, NONCE = 12, TAG = 16
const travel = (from: number, to: number) => from === to ? 0 : to > from ? Math.max(7, (to - from) / 255 * DOWN) : Math.min(-7, (to - from) / 255 * UP)

export function Tamper() {
  const { channel, sent } = useSeal()
  return <TamperBlock key={sent.packet.join()} text={sent.text} packet={sent.packet} open={channel?.open} />
}

/** The packet as a lock: a pin for every byte, and a light that gets through only where none has moved. */
function TamperBlock({ text, packet, open }: { text: string; packet: Uint8Array; open?: (packet: Uint8Array) => Promise<string | null> }) {
  const [changed, setChanged] = useState<Record<number, number>>({})
  const [refused, setRefused] = useState(false)
  const [active, setActive] = useState(0), [held, setHeld] = useState<number | null>(null)
  const grid = useRef<HTMLDivElement>(null), turn = useRef(0), drag = useRef<{ index: number; from: number; y: number; moved: boolean } | null>(null), latest = useRef(changed)
  const count = Object.keys(changed).length, stopped = Math.min(packet.length, ...Object.keys(changed).map(Number))
  const put = async (index: number, value: number) => {
    const next = { ...latest.current }, mine = turn.current += 1
    if (value === packet[index]) delete next[index]; else next[index] = value
    latest.current = next; setChanged(next); setActive(index)
    // Not an animation of a failure: the changed bytes really are handed to the other side's key.
    const answer = await open!(packet.map((byte, at) => next[at] ?? byte))
    if (mine === turn.current) setRefused(answer === null)
  }
  const press = (index: number) => void put(index, index in changed ? packet[index] : packet[index] ^ (1 + Math.floor(Math.random() * 255)))
  const key = (event: KeyboardEvent) => {
    const to = { ArrowRight: active + 1, ArrowLeft: active - 1, Home: 0, End: packet.length - 1 }[event.key], step = { ArrowDown: 16, ArrowUp: -16 }[event.key]
    if (to === undefined && !step) return
    event.preventDefault()
    if (step) return void put(active, Math.min(255, Math.max(0, (changed[active] ?? packet[active]) + step)))
    const next = Math.min(Math.max(to!, 0), packet.length - 1)
    setActive(next); (grid.current!.children[next] as HTMLElement).focus()
  }
  const pull = (event: PointerEvent<HTMLButtonElement>) => {
    const now = drag.current
    if (!now) return
    const moved = event.clientY - now.y
    if (!now.moved && Math.abs(moved) < 4) return
    now.moved = true
    const original = packet[now.index], at = travel(original, now.from) + moved
    // Close to where it was, the pin drops back into place.
    void put(now.index, Math.abs(at) < 5 ? original : Math.round(Math.min(255, Math.max(0, original + at / (at > 0 ? DOWN : UP) * 255))))
  }
  const words = packet.length - NONCE - TAG
  return <div className={styles.tamper} data-tamper data-refused={refused || undefined} style={{ "--wide-row": packet.length <= 80 ? packet.length : fullest(packet.length, 48, 74), "--middle-row": fullest(packet.length, 26, 36), "--narrow-row": fullest(packet.length, 14, 18) } as CSSProperties}>
    <div className={styles.shelf}>
      <p className={styles.arrival} data-fallen={refused || undefined} aria-hidden={refused || undefined} data-tamper-message>{text}</p>
      <p className={styles.refusal} role="status" data-shown={refused || undefined}>{refused && <><b>Mara never sees it.</b> {count === 1 ? "One byte was" : `${count} bytes were`} changed, so it won’t open. Press {count === 1 ? "it" : "them"} again to put {count === 1 ? "it" : "them"} back.</>}</p>
      <div key={refused ? `no-${count}` : "yes"} className={styles.witness}><Pawn id="witness" /></div>
    </div>
    <div ref={grid} role="group" aria-label="The bytes of your message" className={styles.lock} data-held={held !== null || undefined} onKeyDown={key}>
      {Array.from(packet, (byte, index) => {
        const value = changed[index] ?? byte
        return <button key={index} type="button" tabIndex={index === active ? 0 : -1} disabled={!open} aria-pressed={index in changed} aria-label={`Byte ${index + 1}`} className={styles.pin}
          data-part={index < NONCE ? "nonce" : index < packet.length - TAG ? "words" : "seal"} data-lit={index < stopped || undefined} data-stops={index === stopped || undefined} data-held={held === index || undefined}
          style={{ "--deep": byte / 255, "--off": travel(byte, value), "--at": index } as CSSProperties}
          onPointerDown={event => { if (event.pointerType === "touch" || event.button) return; event.currentTarget.setPointerCapture(event.pointerId); drag.current = { index, from: value, y: event.clientY, moved: false }; setHeld(index) }}
          onPointerMove={pull} onPointerUp={() => setHeld(null)} onPointerCancel={() => { drag.current = null; setHeld(null) }}
          onClick={() => { const moved = drag.current?.moved; drag.current = null; if (!moved) press(index) }}>
          <i className={styles.spring} /><i className={styles.driver} /><i className={styles.bitting} /><span>{value.toString(16).padStart(2, "0")}</span>
        </button>
      })}
    </div>
    <ul className={styles.parts}>
      <li data-part="nonce"><b>{NONCE} bytes</b> of chance, so the same words never look the same twice</li>
      <li data-part="words"><b>{words} bytes</b> that are your words</li>
      <li data-part="seal"><b>{TAG} bytes</b> that give it away if any of the others move</li>
    </ul>
  </div>
}

/* ── What the relay keeps ───────────────────────────────────────────────────── */

/** The same fields the relay's own table has, filled in for the message in the opening. */
export function RelayRecord() {
  const { channel, sent } = useSeal()
  const [you, mara] = channel?.addresses ?? [], short = (address?: string) => address ? <><span>{address.slice(0, 8)}</span>…<span>{address.slice(-8)}</span></> : "…"
  const rows: [string, ReactNode][] = [
    ["From", short(you)], ["To", short(mara)], ["Arrived", sent.at ?? "…"], ["Size", `${sent.packet.length} bytes`],
    ["Contents", <span key="sealed" className={styles.sealed}>{toHex(sent.packet)}</span>], ["Deleted", "within seven days"],
  ]
  return <dl className={styles.record} aria-label="What the relay would hold for your message" data-relay-record>{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
}

/* ── The app, small enough to try ───────────────────────────────────────────── */

type Line = { id: number; from: string; text?: string; time: string; file?: [string, string]; poll?: { question: string; options: string[]; votes: Record<string, number> }; state?: "sent" | "read" }
type Chat = { id: string; name: string; about: string; color: string; people?: Record<string, string>; lines: Line[]; unread: number; answers: string[]; seen: string }
const YOU = "you", COLORS = { mara: "#7d4f86", dad: "#2c7a78", kofi: "#9a5b2c", ines: "#44649b", party: "#a1483f" }

const CHATS: Chat[] = [
  { id: "mara", name: "Mara Lindqvist", about: "End-to-end encrypted", color: COLORS.mara, unread: 0, seen: "10:22", answers: ["Perfect.", "Already on my way.", "Ha, noted.", "Tell me on Saturday."], lines: [
    { id: 1, from: "mara", text: "He asked why I bought forty paper hats", time: "10:02" },
    { id: 2, from: YOU, text: "what did you say", time: "10:03", state: "read" },
    { id: 3, from: "mara", text: "Work thing", time: "10:04" },
    { id: 4, from: "mara", file: ["guest-list.pdf", "82 KB"], time: "10:16" },
    { id: 5, from: YOU, text: "Perfect. Nobody mentions the boat.", time: "10:22", state: "read" }] },
  { id: "party", name: "Dad turns 60", about: "You, Mara, Kofi and Ines", color: COLORS.party, people: { mara: "Mara", kofi: "Kofi", ines: "Ines" }, unread: 2, seen: "10:31", answers: ["Yes!", "I’ll bring the speakers.", "Love it."], lines: [
    { id: 1, from: "kofi", text: "Cake people, this is your moment", time: "10:28" },
    { id: 2, from: "kofi", poll: { question: "Which cake?", options: ["Lemon", "Chocolate", "The boat-shaped one"], votes: { mara: 2, kofi: 1, ines: 2 } }, time: "10:29" },
    { id: 3, from: "ines", text: "It HAS to be the boat", time: "10:31" }] },
  { id: "dad", name: "Dad", about: "End-to-end encrypted", color: COLORS.dad, unread: 0, seen: "Yesterday", answers: ["Hm.", "You’re being strange today.", "Your mother said the same thing."], lines: [
    { id: 1, from: "dad", text: "Is anything happening on Saturday?", time: "18:40" },
    { id: 2, from: YOU, text: "no", time: "18:41", state: "read" },
    { id: 3, from: "dad", text: "You answered very fast", time: "18:41" }] },
  { id: "notes", name: "Message yourself", about: "Only on your devices", color: COLORS.ines, unread: 0, seen: "Mon", answers: [], lines: [
    { id: 1, from: YOU, text: "candles, tape, 60 balloons, a believable excuse", time: "09:12" }] },
]

const initials = (chat: { name: string; id: string }) => chat.id === "notes" ? "✓" : chat.name.split(" ").slice(0, 2).map(word => word[0]).join("")
function Face({ color, text, size }: { color: string; text: string; size: number }) {
  return <span className="avatar-tile" aria-hidden="true" style={{ "--tile": color, width: size, height: size, borderRadius: "50%", fontSize: size * .36 } as CSSProperties}>{text}</span>
}
const summary = (line: Line) => line.text ?? line.poll?.question ?? line.file?.[0]
const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })

export function TryIt() {
  const hydrated = useHydrated()
  const [chats, setChats] = useState(CHATS)
  const [openId, setOpenId] = useState("mara"), [list, setList] = useState(false)
  const [draft, setDraft] = useState(""), [query, setQuery] = useState(""), [typing, setTyping] = useState("")
  const [call, setCall] = useState<{ id: string; since: number } | null>(null), [now, setNow] = useState(0)
  const write = useRef<HTMLInputElement>(null), root = useRef<HTMLDivElement>(null), scroll = useRef<HTMLDivElement>(null), timers = useRef<ReturnType<typeof setTimeout>[]>([]), opened = useRef(openId)
  const chat = chats.find(item => item.id === openId)!
  useEffect(() => { opened.current = list ? "" : openId })
  useEffect(() => { const box = scroll.current; if (box) box.scrollTop = box.scrollHeight }, [openId, chat.lines.length, typing, list])

  const add = (id: string, line: Omit<Line, "id" | "time">) => setChats(current => {
    const found = current.find(item => item.id === id)!, next = { ...found, seen: clock(), unread: line.from === YOU || opened.current === id ? 0 : found.unread + 1, lines: [...found.lines, { ...line, id: found.lines.length + 1, time: clock() }] }
    return [next, ...current.filter(item => item.id !== id)]
  })
  const change = (id: string, edit: (chat: Chat) => Chat) => setChats(current => current.map(item => item.id === id ? edit(item) : item))

  // Once somebody is looking, Dad gets curious.
  useEffect(() => {
    const queue = timers.current
    const watch = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      watch.disconnect()
      queue.push(setTimeout(() => add("dad", { from: "dad", text: "Why is everybody whispering?" }), 4200))
    }, { threshold: .6 })
    watch.observe(root.current!)
    return () => { watch.disconnect(); queue.forEach(clearTimeout) }
  }, [])
  useEffect(() => {
    if (!call) return
    const tick = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(tick)
  }, [call])

  const visit = (id: string) => { setOpenId(id); setList(false); change(id, item => ({ ...item, unread: 0 })) }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const text = draft.trim(), to = openId
    if (!text) return
    setDraft(""); if (event.currentTarget.contains(document.activeElement)) write.current?.focus(); add(to, { from: YOU, text, state: "sent" })
    const { answers, people } = chat
    if (!answers.length) return
    const said = chat.lines.filter(line => line.from === YOU).length
    timers.current.push(setTimeout(() => { change(to, item => ({ ...item, lines: item.lines.map(line => ({ ...line, state: line.state && "read" })) })); setTyping(to) }, 700),
      setTimeout(() => { setTyping(""); add(to, { from: people ? Object.keys(people)[said % 3] : to, text: answers[said % answers.length] }) }, 2000))
  }
  const ring = () => { const id = openId; setCall({ id, since: 0 }); timers.current.push(setTimeout(() => { setNow(Date.now()); setCall(current => current?.id === id ? { id, since: Date.now() } : current) }, 1800)) }
  const seconds = call?.since ? Math.max(0, Math.floor((now - call.since) / 1000)) : 0
  const caller = chats.find(item => item.id === call?.id)
  const unread = chats.reduce((sum, item) => sum + item.unread, 0)

  return <div ref={root} className={`chat-shell ${styles.app}`} data-list={list || undefined} data-try>
    <aside className="inbox" aria-label="Example inbox">
      <div className="inbox-brand"><span><AppLogo /></span></div>
      <div className="inbox-header"><label className="search-field"><Search /><span className="sr-only">Search the example</span><input value={query} disabled={!hydrated} placeholder="Search" autoComplete="off" onChange={event => setQuery(event.target.value)} /></label></div>
      <div className="inbox-body"><ul>
        {chats.filter(item => `${item.name} ${item.lines.map(summary).join(" ")}`.toLowerCase().includes(query.trim().toLowerCase())).map(item => {
          const line = item.lines[item.lines.length - 1]
          return <li key={item.id} className="chat-row" data-selected={item.id === openId || undefined} data-unread={item.unread || undefined}>
            <button type="button" className={`chat-row-link ${styles.row}`} disabled={!hydrated} aria-current={item.id === openId || undefined} onClick={() => visit(item.id)}>
              <Face color={item.color} text={initials(item)} size={48} />
              <span className="chat-row-text">
                <span className="chat-row-line"><span className="chat-row-name">{item.name}</span><span className="chat-row-time">{line.from === YOU && item.answers.length > 0 && <Ticks double={line.state === "read"} data-read={line.state === "read" || undefined} />}{item.seen}</span></span>
                <span className="chat-row-line"><span className="chat-row-preview">{typing === item.id ? "Typing…" : <>{line.poll && <PollSmall />}{line.from === YOU ? "You: " : item.people ? `${item.people[line.from]}: ` : ""}{summary(line)}</>}</span>{item.unread > 0 && <span className="count-badge">{item.unread}</span>}</span>
              </span>
            </button>
          </li>
        })}
      </ul></div>
    </aside>
    <div className="chat-main"><section className="thread" aria-label={`Example chat with ${chat.name}`}>
      {call && caller && <div className="call-dock"><div className="call-bar"><div className="call-line">
        <div className="call-who"><Face color={caller.color} text={initials(caller)} size={36} /><div><span className="call-name">{caller.name}</span><p role="status">{call.since ? <>Connected · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</> : "Calling…"}</p></div></div>
        <div className="call-actions"><button type="button" className="call-control" data-tone="end" aria-label="Hang up" onClick={() => setCall(null)}><PhoneOff /></button></div>
      </div></div></div>}
      <header className="thread-header">
        <button type="button" className={`thread-back ${styles.back}`} aria-label={`Back to chats${unread ? `, ${unread} unread` : ""}`} onClick={() => setList(true)}><ChevronLeft />{unread > 0 && unread}</button>
        <div className="thread-about"><Face color={chat.color} text={initials(chat)} size={36} /><div><h3>{chat.name}</h3><p>{typing === chat.id ? "typing…" : chat.about}</p></div></div>
        <div className="thread-actions">{chat.id !== "notes" && <button type="button" className="thread-action" aria-label={`Call ${chat.name}`} disabled={!hydrated || !!call} onClick={ring}><Phone /></button>}</div>
      </header>
      <div className="thread-scroll"><div ref={scroll} className={`thread-list ${styles.lines}`}>
        {chat.lines.map((line, index) => {
          const mine = line.from === YOU, before = chat.lines[index - 1]?.from === line.from, after = chat.lines[index + 1]?.from === line.from, who = chat.people?.[line.from]
          const meta = <span className="bubble-meta" data-tracked={mine || undefined} data-text={line.time}><span>{line.time}{mine && <span className="bubble-status" data-delivery={line.state}><Ticks double={line.state === "read"} /></span>}</span></span>
          return <div key={line.id} className="message" data-mine={mine || undefined} data-message-run={before ? "continuation" : "start"} data-last={index === chat.lines.length - 1 || undefined}>
            <div className={`message-line ${index >= (CHATS.find(item => item.id === chat.id)!.lines.length) ? `message-enter ${mine ? "origin-bottom-right" : "origin-bottom-left"}` : ""}`}>
              {who && !mine && <span className="message-avatar">{!after && <Face color={COLORS[line.from as keyof typeof COLORS]} text={who[0]} size={32} />}</span>}
              <div className="bubble" data-joined-top={before || undefined} data-joined-bottom={after || undefined} data-tail={!after || undefined}>
                {who && !mine && !before && <p className="bubble-sender" style={{ "--tile": COLORS[line.from as keyof typeof COLORS] } as CSSProperties}>{who}</p>}
                {line.file && <div className="file"><FileTile name={line.file[0]} /><div className="file-text"><p>{line.file[0]}</p><p>{line.file[1]}</p></div></div>}
                {line.poll && <div className="poll"><p className="poll-question">{line.poll.question}</p><div role="group" aria-label={line.poll.question}>{line.poll.options.map((option, at) => {
                  const votes = Object.values(line.poll!.votes), total = votes.length, mineToo = line.poll!.votes[YOU] === at, number = votes.filter(vote => vote === at).length
                  return <button key={option} type="button" className="poll-option" disabled={!hydrated} aria-pressed={mineToo} onClick={() => change(chat.id, item => ({ ...item, lines: item.lines.map(other => other.id === line.id ? { ...other, poll: { ...other.poll!, votes: { ...other.poll!.votes, [YOU]: at } } } : other) }))}>
                    <span aria-hidden="true" className="poll-mark">{mineToo && <CheckSmall />}</span><span className="poll-text">{option}</span><span className="poll-count">{number}<span className="sr-only"> votes</span></span>
                    <span aria-hidden="true" className="poll-bar"><span style={{ transform: `translateX(${(number / total - 1) * 100}%)` }} /></span>
                  </button>
                })}</div><p className="poll-total">{Object.keys(line.poll.votes).length} votes</p></div>}
                {line.text ? <div className="bubble-text">{line.text}{meta}</div> : meta}
              </div>
            </div>
          </div>
        })}
        {typing === chat.id && <div className={`message ${styles.typing}`}><div className="message-line"><div className="bubble" data-tail><span className={styles.dots} aria-hidden="true"><i /><i /><i /></span></div></div></div>}
      </div></div>
      <footer className="chat-composer"><form className="composer" aria-label={`Example message to ${chat.name}`} onSubmit={submit}><div className="composer-field"><div className={`composer-row ${styles.composer}`}>
        <Lock aria-hidden="true" /><input ref={write} value={draft} readOnly={!hydrated} maxLength={200} placeholder="Write a message…" aria-label={`Write to ${chat.name}`} autoComplete="off" onChange={event => setDraft(event.target.value)} />
        <span className="composer-send" data-mode={draft.trim() ? "send" : "voice"}>{!draft.trim() && <span className="composer-mic" aria-hidden="true"><Mic /></span>}<Button type="submit" size="icon" aria-label="Send the example message" onMouseDown={event => event.preventDefault()} disabled={!draft.trim()} className="composer-submit size-full min-h-0 min-w-0 rounded-full shadow-none"><ArrowUp /></Button></span>
      </div></div></form></footer>
    </section></div>
  </div>
}
