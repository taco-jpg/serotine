import { PEER_ONLY } from "@/lib/peer-mode"
import type { Metadata } from "next"
import Link from "next/link"
import { AppLogo } from "@/components/ui/app-logo"
import { Heading, LandingTheme, Link as TextLink, Text } from "./landing-astryx"
import { PalettePicker, SealProvider, ThemeToggle } from "./landing-client"
import { RelayRecord, Tamper, TryIt } from "./landing-examples"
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
  return <Link prefetch={false} href="/login" className="site-go">Create your identity</Link>
}

function Bar() {
  return <header className={`site-bar ${styles.header}`}>
    <Link href="/" className="site-brand" aria-label="Serotine home"><AppLogo /></Link>
    <nav className={styles.nav} aria-label="On this page">
      <TextLink type="inherit" color="inherit" className="site-link" href="#try">Try it</TextLink>
      <TextLink type="inherit" color="inherit" className="site-link" href="#limits">Limits</TextLink>
      <TextLink type="inherit" color="inherit" className="site-link" href={repository} target="_blank" rel="noopener noreferrer">Source</TextLink>
    </nav>
    <Link prefetch={false} href="/chat" className="site-link">Open app</Link>
    <ThemeToggle />
  </header>
}

// A heading and what follows it are one paragraph here, in one size. The largest words on this
// page are the ones its reader writes.
export default function LandingPage() {
  return (
    <LandingTheme>
      <div id="serotine-landing" className={`site-field ${styles.landing}`}>
        <a href="#main" className={styles.skipLink}>Skip to content</a>
        <Bar />
        <SealProvider>
          <main id="main" tabIndex={-1}>
            <Opening>
              <Heading level={1} id="hero-title">{PEER_ONLY ? "Straight from one device to another." : "The server only gets the shadow."}</Heading>{" "}
              <Text as="p" display="inline">{PEER_ONLY ? "Pair with a contact to send encrypted messages and files. The site serves the app. Your devices handle delivery." : "Serotine is a messenger that only the people in a chat can read. Type in the bubble and move the light."}</Text>
              <CreateIdentity />
            </Opening>

            <section className={styles.bytesSection} aria-labelledby="tamper-title">
              <div className="site-say">
                <Heading level={2} id="tamper-title">Try to change it.</Heading>{" "}
                <Text as="p" display="inline">This is your message on its way to Mara, really encrypted, here in this tab. Press any byte, or pull it.</Text>
              </div>
              <Tamper />
            </section>

            <section id="try" className={styles.trySection} aria-labelledby="try-title">
              <div className={styles.caption}>
                <div className="site-say">
                  <Heading level={2} id="try-title">Go ahead, look around.</Heading>{" "}
                  <Text as="p" display="inline">Answer Mara, vote on the cake, call somebody.</Text>
                </div>
                <PalettePicker />
              </div>
              <TryIt />
            </section>

            <section id="limits" className={styles.limits} aria-labelledby="limits-title">
              <div className="site-say">
                <Heading level={2} id="limits-title">What it can’t do yet.</Heading>{" "}
                <TextLink type="inherit" color="inherit" hasUnderline href={`${repository}#readme`} target="_blank" rel="noopener noreferrer" className={styles.quiet}>Read the technical details</TextLink>
              </div>
              <ol className={styles.limitList}>
                {limits.map(([title, detail], index) => <li key={title}>
                  <Heading level={3} className={styles.itemTitle}>{title}</Heading>
                  <div>
                    <Text as="p" display="block">{detail}</Text>
                    {index === 2 && !PEER_ONLY && <RelayRecord />}
                  </div>
                </li>)}
              </ol>
            </section>

            <Ending footer={<footer className={styles.footer}>
              <AppLogo />
              <Text as="p" display="block">Inspired by <TextLink type="inherit" color="inherit" hasUnderline href="https://doi.org/10.1109/TIT.1976.1055638" target="_blank" rel="noopener noreferrer"><cite>New Directions in Cryptography</cite></TextLink> by Whitfield Diffie and Martin Hellman.</Text>
            </footer>}>
              <Heading level={2} id="address-title">Press the keyhole. That’s the whole sign-up.</Heading>{" "}
              <Text as="p" display="inline">Your device makes two keys. One stays with you; the other is the address your friends scan. This one is only for show.</Text>
              <CreateIdentity />
            </Ending>
          </main>
        </SealProvider>
      </div>
    </LandingTheme>
  )
}
