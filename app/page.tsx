import type { Metadata } from "next"
import Link from "next/link"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { LandingEnhancements, ThemeControl } from "./landing-controls"
import styles from "./landing.module.css"

const repository = "https://github.com/taco-jpg/serotine"
// Display only: these fixtures never enter an account, contact, or identity store.
const exampleIdentity = "04" + "1976a9aa".repeat(16)
const exampleGroup = ["b7d24e91", "8f3a6d02", "a9c37f2e", "0a6c83f5"].map(part => "04" + part.repeat(16))

export const metadata: Metadata = {
  title: "Serotine — Private messaging for the people you choose",
  description: "Private messaging for the people you choose. End-to-end encrypted messages, files and voice notes, with an identity made on your own device instead of a phone number or email address.",
}

function Arrow({ direction = "right" }: { direction?: "right" | "up" | "down" | "diagonal" }) {
  const paths = { right: "M4 10h12m-5-5 5 5-5 5", up: "M10 16V4m-5 5 5-5 5 5", down: "M10 4v12m-5-5 5 5 5-5", diagonal: "M6 14 14 6M7 6h7v7" }
  return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><path d={paths[direction]} stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

function Lock() {
  return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><rect x="4.5" y="9" width="11" height="8" rx="2" stroke="currentColor" strokeWidth="1.5" /><path d="M7 9V6.5a3 3 0 0 1 6 0V9" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
}

function Check() {
  return <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false"><path d="m5 10.5 3.2 3L15 6.5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
}

export default function LandingPage() {
  return (
    <div id="serotine-landing" className={styles.landing}>
      <a href="#main" className={styles.skipLink}>Skip to content</a>
      <header className={styles.header}>
        <Link href="/" className={styles.brand} aria-label="Serotine home"><AppLogo /></Link>
        <nav className={styles.nav} aria-label="On this page">
          <a href="#how-it-works">How it works</a>
          <a href="#things-to-know">Limits</a>
          <a href={repository} target="_blank" rel="noopener noreferrer">Source <Arrow direction="diagonal" /></a>
        </nav>
        <div className={styles.headerActions}><ThemeControl /><Button asChild variant="outline" className={styles.headerEntry}><Link prefetch={false} href="/login">Open app</Link></Button></div>
      </header>
      <main id="main" tabIndex={-1}>
        <section className={styles.story} data-story aria-labelledby="hero-title">
          <div className={styles.camera}>
            <div className={styles.intro}>
              <h1 id="hero-title">Say it to them.<br />Only them.</h1>
              <p className={styles.lede}>Private messaging for the people you choose. Your identity is a key made on this device, not a phone number or an email address.</p>
              <p className={styles.facts}><span><Check />End-to-end encrypted</span><span><Check />Open source</span><span><Check />Runs in your browser</span></p>
            </div>

            <div className={styles.actions}>
              <Button asChild size="lg" className={styles.primaryEntry}><Link prefetch={false} href="/login">Create your identity <Arrow /></Link></Button>
              <a href="#how-it-works" className={styles.secondaryEntry}>How it works <Arrow direction="down" /></a>
            </div>

            <div className={styles.stage} data-stage>
              <div className={styles.conversation} data-conversation>
                <div className={styles.contactBar}>
                  <details className={styles.identityDetail} data-identity>
                    <summary>
                      <span className={styles.identityMark}><IdentityIcon pubKey={exampleIdentity} size={36} /></span>
                      <span className={styles.contactName}>Mara<span className={styles.contactHint}>041976a9…76a9aa</span></span>
                      <span className={styles.identityPlus} aria-hidden="true">+</span>
                    </summary>
                    <div className={styles.identityPopover}><p>“Mara” is the name you gave this contact. Underneath, it’s a public key:</p><code>041976a9…76a9aa</code><small>Display-only identity, not a contact you can message.</small></div>
                  </details>
                  <span className={styles.exampleLabel}>Example</span>
                </div>

                <div className={styles.thread} data-demo-viewport>
                  <div className={styles.exampleMessages} aria-hidden="true">
                    <span className={styles.dayPill}>Today</span>
                    <div className={styles.incoming} data-first-message><p>Taking the long way home.</p><span className={styles.time}>18:41</span></div>
                    <div className={styles.travellingMessage} data-travelling-message>
                      <div className={styles.outgoingBubble}>
                        <div className={styles.messageLayers}><p className={styles.plainMessage}>Tell me when you get there.</p><p className={styles.sealedMessage}><Lock />a9c3 7f2e b408 d16a 03f8</p><span className={styles.envelopeEdge} /></div>
                      </div>
                      <span className={styles.time}><span className={styles.receipt}><span className={styles.receiptSent}>Sent</span><span className={styles.receiptDelivered}>Delivered</span></span> · 18:42</span>
                    </div>
                    <div className={styles.arrivingMessage} data-arriving-message><p>Made it. You would’ve loved the sky.</p><span className={styles.time}>18:46</span></div>
                  </div>
                  <p className={styles.srOnly}>Illustrative conversation. Mara: Taking the long way home. You: Tell me when you get there. Mara: Made it. You would’ve loved the sky. Scrolling changes the message’s visual representation; it is not actual encryption.</p>
                  <div className={styles.demoLog} role="log" aria-label="Demo conversation" aria-live="polite" aria-relevant="additions" tabIndex={0} data-demo-log />
                </div>

                <details className={styles.room} data-room>
                  <summary>
                    <span className={styles.composerPrompt}><span className={styles.idlePrompt}>Write something back</span><span className={styles.closePrompt}>Close the demo</span></span>
                    <span className={styles.composerButton}><span className={styles.sendGlyph}><Arrow direction="up" /></span><span className={styles.closeGlyph} aria-hidden="true">×</span></span>
                  </summary>
                  <div className={styles.roomInside}>
                    <p id="demo-disclosure" className={styles.demoDisclosure}><strong>Local demo</strong> Scripted replies, not a person or AI. Nothing is sent or saved. Closing clears your notes.</p>
                    <form data-demo-form aria-label="Write a demo note" aria-describedby="demo-disclosure">
                      <fieldset disabled data-demo-fields className={styles.demoFields}>
                        <legend className={styles.srOnly}>Your note</legend>
                        <label htmlFor="demo-note" className={styles.srOnly}>Your note</label>
                        <div className={styles.demoComposer}><textarea id="demo-note" name="note" rows={1} maxLength={280} placeholder="Write a note…" autoComplete="off" spellCheck aria-describedby="demo-help" /><button type="submit" aria-label="Send demo note"><Arrow direction="up" /></button></div>
                        <div className={styles.demoFooter}><span id="demo-help">Enter to send · Shift + Enter for a new line</span><button type="button" data-demo-reset>Start again</button></div>
                      </fieldset>
                      <p className={styles.demoStatus} data-demo-status role="status" />
                    </form>
                    <noscript><p className={styles.demoDisclosure}>The local demo needs JavaScript. The conversation, disclosures, and app links still work.</p></noscript>
                  </div>
                </details>
              </div>

              <div className={styles.storyMeta} aria-hidden="true">
                <span className={styles.edgeNote}><Lock /><span data-edge-copy>Written on your device.</span></span>
                <span className={styles.storySteps}><span /><span /><span /></span>
              </div>
            </div>

            <div className={styles.storyFooter}>
              <span className={styles.scrollHint} aria-hidden="true">Scroll to send <Arrow direction="down" /></span>
              <label className={styles.motionControl}><input type="checkbox" data-still /> Still view</label>
            </div>
          </div>
        </section>

        <section id="how-it-works" className={styles.features} aria-labelledby="features-title">
          <div className={styles.sectionHead}>
            <h2 id="features-title">Built so the server in the middle can’t read along.</h2>
            <p>Serotine encrypts on your device and hands the relay a sealed envelope. Only the people in the conversation hold the keys to open it.</p>
          </div>
          <ol className={styles.featureList}>
            <li>
              <span className={styles.index} aria-hidden="true">01</span>
              <div className={styles.featureText}><h3>An identity, not an account</h3><p>Serotine creates your key pair in this browser. People reach you by your public address or a QR code, and every contact is a name you chose.</p></div>
              <div className={styles.specimen} aria-hidden="true"><span className={styles.specimenAvatar}><IdentityIcon pubKey={exampleIdentity} size={32} /></span><code>04 1976 a9aa 1976<br />a9aa 1976 a9aa …</code></div>
            </li>
            <li>
              <span className={styles.index} aria-hidden="true">02</span>
              <div className={styles.featureText}><h3>Sealed before it leaves</h3><p>Messages, files and voice notes are encrypted before they leave your device. The relay passes along envelopes it has no key for.</p></div>
              <div className={styles.specimen} aria-hidden="true"><span className={styles.specimenPlain}>Tell me when you get there.</span><span className={styles.specimenSealed}><Lock />a9c3 7f2e b408 d16a 03f8</span></div>
            </li>
            <li>
              <span className={styles.index} aria-hidden="true">03</span>
              <div className={styles.featureText}><h3>Groups, communities and calls</h3><p>Group chats for up to twenty people, invitation-only communities with channels, and voice or video calls over encrypted WebRTC.</p></div>
              <div className={styles.specimen} aria-hidden="true"><span className={styles.avatarStack}>{exampleGroup.map(key => <span key={key}><IdentityIcon pubKey={key} size={32} /></span>)}</span><span className={styles.specimenCaption}>Invited, never added</span></div>
            </li>
            <li>
              <span className={styles.index} aria-hidden="true">04</span>
              <div className={styles.featureText}><h3>Open source, limits included</h3><p>The client and relay are public on GitHub, together with notes on exactly what Serotine does not protect against yet.</p></div>
              <div className={styles.specimen}><a href={repository} target="_blank" rel="noopener noreferrer" className={styles.repoLink}>taco-jpg/serotine <Arrow direction="diagonal" /></a></div>
            </li>
          </ol>
        </section>

        <section id="things-to-know" className={styles.limits} aria-labelledby="limits-title">
          <div className={styles.sectionHead}>
            <h2 id="limits-title">A few things to know</h2>
            <p>Serotine is young software. Here is where its protection stops today.</p>
          </div>
          <ul className={styles.limitList}>
            <li><h3>No independent audit</h3><p>Serotine has not undergone an independent security audit.</p></li>
            <li><h3>No forward secrecy yet</h3><p>The current protocol does not provide forward secrecy. A compromised device can expose messages and keys.</p></li>
            <li><h3>The relay sees metadata</h3><p>The relay can see routing addresses and timing, and keeps encrypted payloads for up to seven days.</p></li>
            <li><h3>Deleting is local</h3><p>Deleting a message does not erase a recipient’s copy.</p></li>
          </ul>
          <div className={styles.limitsFooter}>
            <p>The conversation above is illustrative; no real message or key is created. The local demo uses fixed rules, not encryption or a network connection. It does not demonstrate the security of the real app.</p>
            <a href={`${repository}#readme`} target="_blank" rel="noopener noreferrer">Read the implementation and its limits <Arrow direction="diagonal" /></a>
          </div>
        </section>

        <section id="your-conversation" className={styles.continuation} data-continuation aria-labelledby="continuation-title">
          <div className={styles.closing}>
            <div className={styles.closingCopy}>
              <h2 id="continuation-title">Start with one person.</h2>
              <p>Create an identity, share your address with someone you trust, and send the first message.</p>
              <div className={styles.invitation}><Button asChild size="lg" className={styles.primaryEntry}><Link prefetch={false} href="/login">Start your conversation <Arrow /></Link></Button><p className={styles.entryNote}>No email address or phone number.</p></div>
            </div>
            <div className={styles.echo}>
              <div className={styles.echoNote}><p data-echo>I thought you’d like this.</p><span className={styles.echoMeta}>Now</span></div>
              <span className={styles.echoCaption} data-echo-caption>The first message can be this small.</span>
            </div>
          </div>
        </section>
      </main>
      <footer className={styles.footer}>
        <div className={styles.footerTop}>
          <a href="#serotine-landing" className={styles.footerBrand}>serotine<span>.</span></a>
          <a href={repository} target="_blank" rel="noopener noreferrer" className={styles.footerLink}>Source on GitHub <Arrow direction="diagonal" /></a>
        </div>
        <details className={styles.marginNote}><summary>A margin note <span aria-hidden="true">+</span></summary><p><span>1976</span> · <a href="https://doi.org/10.1109/TIT.1976.1055638" target="_blank" rel="noopener noreferrer"><cite>New Directions in Cryptography</cite></a>. Whitfield Diffie and Martin Hellman.</p></details>
      </footer>
      <LandingEnhancements />
    </div>
  )
}
