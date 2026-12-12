import type { Metadata } from "next"
import Link from "next/link"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { IdentityIcon } from "@/components/ui/identity-icon"
import { Code, Heading, LandingTheme, Link as TextLink, Text } from "./landing-astryx"
import { SealDemo, ThemeToggle } from "./landing-client"
import styles from "./landing.module.css"

const repository = "https://github.com/taco-jpg/serotine"
// Display only: this example key never enters an account, contact or identity store.
const exampleKey = "04" + "1976a9aa".repeat(16)
const keyGroups = exampleKey.match(/.{1,4}/g) ?? []

export const metadata: Metadata = {
  title: "Serotine — Private messaging for the people you choose",
  description: "Private messaging for the people you choose. End-to-end encrypted messages, files and voice notes, with an identity made on your own device instead of a phone number or email address.",
}

const sends = [
  ["Messages, files, voice notes", "Sealed before they leave your device."],
  ["Groups", "Up to twenty people in one chat."],
  ["Communities", "Invitation-only, with channels."],
  ["Calls", "Voice and video over encrypted WebRTC."],
]

const limits = [
  ["It hasn’t been audited.", "Serotine has not undergone an independent security audit."],
  ["No forward secrecy yet.", "The protocol does not provide forward secrecy. A stolen device can expose past messages."],
  ["The relay sees metadata.", "It sees routing addresses and timing, and holds sealed payloads for up to seven days."],
  ["Deleting is local.", "Deleting a message does not erase a recipient’s copy."],
]

export default function LandingPage() {
  return (
    <LandingTheme>
      <div id="serotine-landing" className={styles.landing}>
        <a href="#main" className={styles.skipLink}>Skip to content</a>
        <header className={styles.header}>
          <Link href="/" className={styles.brand} aria-label="Serotine home"><AppLogo /></Link>
          <nav className={styles.nav} aria-label="On this page">
            <TextLink type="inherit" color="secondary" href="#how-it-works">How it works</TextLink>
            <TextLink type="inherit" color="secondary" href="#limits">Limits</TextLink>
            <TextLink type="inherit" color="secondary" href={repository} target="_blank" rel="noopener noreferrer">Source</TextLink>
          </nav>
          <ThemeToggle />
          <Button asChild variant="outline" className={styles.openApp}><Link prefetch={false} href="/chat">Open app</Link></Button>
        </header>

        <main id="main" tabIndex={-1}>
          <section className={styles.hero} aria-labelledby="hero-title">
            <div className={styles.heroText}>
              <Heading level={1} id="hero-title" className={styles.heroTitle}>Only they can read it.</Heading>
              <Text as="p" display="block" color="secondary" className={styles.heroLine}>Private messaging for the people you choose, with no phone number or email.</Text>
              <div className={styles.heroActions}>
                <Button asChild size="lg" className={styles.primary}><Link prefetch={false} href="/login">Create your identity</Link></Button>
                <TextLink type="inherit" color="primary" hasUnderline href="#how-it-works" className={styles.quiet}>How it works</TextLink>
              </div>
            </div>
            <SealDemo />
          </section>

          <section id="how-it-works" className={styles.identity} aria-labelledby="identity-title">
            <div className={styles.identityText}>
              <Heading level={2} id="identity-title" className={styles.sectionTitle}>No phone number. A key.</Heading>
              <Text as="p" display="block" color="secondary" className={styles.body}>Your key pair is made in this browser. People reach you by its address or a QR code.</Text>
              <Text as="p" display="block" color="secondary" className={styles.body}>The relay carries envelopes it has no key for.</Text>
            </div>
            <figure className={styles.keyObject} aria-label="An example public key, named Mara">
              <figcaption className={styles.keyName}><IdentityIcon pubKey={exampleKey} size={40} /><span><strong>Mara</strong> is the name you gave this key.</span></figcaption>
              <Code className={styles.keyText}>{keyGroups.map((group, index) => <span key={index}>{group} </span>)}</Code>
            </figure>
          </section>

          <section className={styles.sends} aria-labelledby="sends-title">
            <Heading level={2} id="sends-title" className={styles.sectionTitle}>Everything a conversation needs.</Heading>
            <ul className={styles.sendList}>
              {sends.map(([title, detail]) => <li key={title}><Heading level={3} className={styles.sendTitle}>{title}</Heading><Text as="p" display="block" color="secondary">{detail}</Text></li>)}
            </ul>
          </section>

          <section id="limits" className={styles.limits} aria-labelledby="limits-title">
            <div className={styles.limitsHead}>
              <Heading level={2} id="limits-title" className={styles.sectionTitle}>What it doesn’t do yet.</Heading>
              <TextLink type="inherit" color="primary" hasUnderline href={`${repository}#readme`} target="_blank" rel="noopener noreferrer" className={styles.quiet}>Read the implementation and its limits</TextLink>
            </div>
            <ol className={styles.limitList}>
              {limits.map(([title, detail]) => <li key={title}><Heading level={3} className={styles.limitTitle}>{title}</Heading><Text as="p" display="block" color="secondary">{detail}</Text></li>)}
            </ol>
          </section>

          <section className={styles.closing} aria-labelledby="closing-title">
            <Heading level={2} id="closing-title" className={styles.closingTitle}>Start with one person.</Heading>
            <Text as="p" display="block" color="secondary" className={styles.body}>Make an identity, share your address with someone you trust, and send the first message.</Text>
            <div className={styles.heroActions}>
              <Button asChild size="lg" className={styles.primary}><Link prefetch={false} href="/login">Create your identity</Link></Button>
              <TextLink type="inherit" color="primary" hasUnderline href={repository} target="_blank" rel="noopener noreferrer" className={styles.quiet}>Source on GitHub</TextLink>
            </div>
          </section>
        </main>

        <footer className={styles.footer}>
          <span className={styles.wordmark}>serotine<span>.</span></span>
          <Text as="p" display="block" color="secondary" className={styles.footnote}>Built on an idea from 1976: <TextLink type="inherit" color="inherit" hasUnderline href="https://doi.org/10.1109/TIT.1976.1055638" target="_blank" rel="noopener noreferrer"><cite>New Directions in Cryptography</cite></TextLink> by Whitfield Diffie and Martin Hellman.</Text>
        </footer>
      </div>
    </LandingTheme>
  )
}
