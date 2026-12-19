import type { Metadata } from "next"
import Link from "next/link"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { Lake } from "@/components/ui/lake"
import { Heading, LandingTheme, Link as TextLink, Text } from "./landing-astryx"
import { SealDemo, ThemeToggle } from "./landing-client"
import styles from "./landing.module.css"

const repository = "https://github.com/taco-jpg/serotine"
export const metadata: Metadata = {
  title: "Serotine — Private messaging for the people you choose",
  description: "Private messaging for the people you choose. End-to-end encrypted messages, files and voice notes, with an identity made on your own device instead of a phone number or email address.",
}

const steps = [
  ["Create an identity", "Your browser makes a pair of keys. Save a backup before you clear your browser data or switch devices."],
  ["Swap addresses", "Share your public address or QR code with a friend. You can compare fingerprints in person to check who you’re talking to."],
  ["Start a chat", "Send messages, files and voice notes, or call over voice and video. For more people, create a group or an invite-only community."],
]

const limits = [
  ["It hasn’t been audited.", "Serotine has not undergone an independent security audit."],
  ["No forward secrecy yet.", "The protocol does not provide forward secrecy. A stolen device can expose past messages."],
  ["The relay sees metadata.", "It sees routing addresses and timing, and holds sealed payloads for up to seven days."],
  ["Deleting is local.", "Deleting a message does not erase a recipient’s copy."],
]

function CreateIdentity() {
  return <Button asChild size="lg" className={styles.primary}>
    <Link prefetch={false} href="/login">
      Create your identity
      <svg viewBox="0 0 20 20" fill="none" aria-hidden="true" focusable="false">
        <path d="M3 10h14m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    </Link>
  </Button>
}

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
          <section className={`lakeside ${styles.hero}`} aria-labelledby="hero-title">
            <Lake />
            <Heading level={1} id="hero-title" className={styles.heroTitle}>Only <em>they</em> can read it.</Heading>
            <Text as="p" display="block" color="secondary" className={styles.heroLine}>Private messaging for the people you choose, with no phone number or email.</Text>
            <CreateIdentity />
          </section>

          <section id="how-it-works" className={styles.section} aria-labelledby="demo-title">
            <Heading level={2} id="demo-title" className={styles.sectionTitle}>What happens when you send a message?</Heading>
            <SealDemo />
          </section>

          <section className={styles.section} aria-labelledby="identity-title">
            <Heading level={2} id="identity-title" className={styles.sectionTitle}>Your first conversation</Heading>
            <ol className={styles.steps}>
              {steps.map(([title, detail]) => <li key={title}>
                <Heading level={3} className={styles.itemTitle}>{title}</Heading>
                <Text as="p" display="block" color="secondary">{detail}</Text>
              </li>)}
            </ol>
          </section>

          <section id="limits" className={`${styles.section} ${styles.limits}`} aria-labelledby="limits-title">
            <div>
              <Heading level={2} id="limits-title" className={styles.sectionTitle}>Privacy limits</Heading>
              <TextLink type="inherit" color="primary" hasUnderline href={`${repository}#readme`} target="_blank" rel="noopener noreferrer" className={styles.quiet}>Read the technical details</TextLink>
            </div>
            <ol className={styles.limitList}>
              {limits.map(([title, detail]) => <li key={title}>
                <Heading level={3} className={styles.itemTitle}>{title}</Heading>
                <Text as="p" display="block" color="secondary">{detail}</Text>
              </li>)}
            </ol>
          </section>

          <section className={`${styles.section} ${styles.closing}`} aria-labelledby="closing-title">
            <Heading level={2} id="closing-title" className={styles.sectionTitle}>Ready to say hello?</Heading>
            <CreateIdentity />
          </section>
        </main>
        <footer className={styles.footer}>
          <AppLogo />
          <Text as="p" display="block" color="secondary" className={styles.footnote}>Inspired by <TextLink type="inherit" color="inherit" hasUnderline href="https://doi.org/10.1109/TIT.1976.1055638" target="_blank" rel="noopener noreferrer"><cite>New Directions in Cryptography</cite></TextLink> by Whitfield Diffie and Martin Hellman.</Text>
        </footer>
      </div>
    </LandingTheme>
  )
}
