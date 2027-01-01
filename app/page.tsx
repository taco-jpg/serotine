import { PEER_ONLY } from "@/lib/peer-mode"
import type { Metadata } from "next"
import Link from "next/link"
import { AppLogo } from "@/components/ui/app-logo"
import { Button } from "@/components/ui/button"
import { Heading, LandingTheme, Link as TextLink, Text } from "./landing-astryx"
import { PalettePicker, SealProvider, ThemeToggle } from "./landing-client"
import { AddressMaker, Tamper, TryIt } from "./landing-examples"
import { Ending, Opening } from "./landing-stage"
import styles from "./landing.module.css"

const repository = "https://github.com/taco-jpg/serotine"
export const metadata: Metadata = {
  title: "Serotine — Private messaging for the people you choose",
  description: "Private messaging for the people you choose. End-to-end encrypted messages, files and voice notes, with an identity made on your own device instead of a phone number or email address.",
}

const limits = [
  ["It hasn’t been audited.", "Serotine has not undergone an independent security audit."],
  ["No forward secrecy yet.", "The protocol does not provide forward secrecy. A stolen device can expose past messages."],
  PEER_ONLY ? ["Both devices must be online.", "Your contact may see your network address. Direct connections can fail on restrictive networks."] : ["The relay sees metadata.", "It sees routing addresses and timing, and holds sealed payloads for up to seven days."],
  ["Deleting is local.", "Deleting a message does not erase a recipient’s copy."],
]

function CreateIdentity() {
  return <Button asChild className={styles.primary}><Link prefetch={false} href="/login">Create your identity</Link></Button>
}

function Bar() {
  return <header className={`site-bar ${styles.header}`}>
    <Link href="/" className="site-brand" aria-label="Serotine home"><AppLogo /></Link>
    <nav className={styles.nav} aria-label="On this page">
      <TextLink type="inherit" color="inherit" className="site-link" href="#try">Try it</TextLink>
      <TextLink type="inherit" color="inherit" className="site-link" href="#limits">Limits</TextLink>
      <TextLink type="inherit" color="inherit" className="site-link" href={repository} target="_blank" rel="noopener noreferrer">Source</TextLink>
    </nav>
    <ThemeToggle />
    <Button asChild className={styles.openApp}><Link prefetch={false} href="/chat">Open app</Link></Button>
  </header>
}

export default function LandingPage() {
  return (
    <LandingTheme>
      <div id="serotine-landing" className={`site-field ${styles.landing}`}>
        <a href="#main" className={styles.skipLink}>Skip to content</a>
        <Bar />
        <SealProvider>
          <main id="main" tabIndex={-1}>
            <Opening>
              <Heading level={1} id="hero-title" className={styles.title}>{PEER_ONLY ? "Straight from one device to another." : "The server only gets the shadow."}</Heading>
              <div className={styles.lead}>
                <Text as="p" display="block">{PEER_ONLY ? "Pair with a contact to send encrypted messages and files. The site serves the app. Your devices handle delivery." : "Serotine is a messenger that only the people in a chat can read. Type in the bubble and move the light."}</Text>
                <CreateIdentity />
              </div>
            </Opening>

            <section className={styles.bytesSection} aria-labelledby="tamper-title">
              <div className={styles.caption}>
                <Heading level={2} id="tamper-title" className={styles.subtitle}>Try to change it.</Heading>
                <Text as="p" display="block">This is your message on its way to Mara, really encrypted, here in this tab. Press any byte.</Text>
              </div>
              <Tamper />
            </section>

            <section id="try" className={styles.trySection} aria-labelledby="try-title">
              <div className={styles.caption}>
                <Heading level={2} id="try-title" className={styles.subtitle}>Go ahead, look around.</Heading>
                <PalettePicker />
              </div>
              <TryIt />
            </section>

            <section className={styles.addressSection} aria-labelledby="address-title">
              <div className={styles.caption}>
                <Heading level={2} id="address-title" className={styles.subtitle}>Press it. That’s the whole sign-up.</Heading>
                <Text as="p" display="block">Your device makes two keys. One stays with you; the other is the address your friends scan. This one is only for show.</Text>
              </div>
              <AddressMaker />
            </section>

            <section id="limits" className={styles.limits} aria-labelledby="limits-title">
              <div className={styles.caption}>
                <Heading level={2} id="limits-title" className={styles.subtitle}>What it can’t do yet.</Heading>
                <TextLink type="inherit" color="inherit" hasUnderline href={`${repository}#readme`} target="_blank" rel="noopener noreferrer" className={styles.quiet}>Read the technical details</TextLink>
              </div>
              <ol className={styles.limitList}>
                {limits.map(([title, detail]) => <li key={title}>
                  <Heading level={3} className={styles.itemTitle}>{title}</Heading>
                  <Text as="p" display="block">{detail}</Text>
                </li>)}
              </ol>
            </section>
          </main>

          <Ending footer={<footer className={styles.footer}>
            <AppLogo />
            <Text as="p" display="block">Inspired by <TextLink type="inherit" color="inherit" hasUnderline href="https://doi.org/10.1109/TIT.1976.1055638" target="_blank" rel="noopener noreferrer"><cite>New Directions in Cryptography</cite></TextLink> by Whitfield Diffie and Martin Hellman.</Text>
          </footer>}>
            <Heading level={2} id="closing-title" className={styles.title}>Bring your people.</Heading>
            <CreateIdentity />
          </Ending>
        </SealProvider>
      </div>
    </LandingTheme>
  )
}
