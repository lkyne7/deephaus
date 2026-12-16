import type { Metadata } from "next";
import Link from "next/link";
import { DownloadCards } from "@/components/landing/download-cards";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { IosAppAction } from "@/components/landing/platform-cards";
import { Reveal } from "@/components/landing/reveal";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { PageStructuredData } from "@/components/landing/structured-data";
import { FadeIn } from "@/components/motion/fade-in";
import { INTEGRATIONS_PAGE, IOS_APP } from "@/lib/apps";
import { DESKTOP_RELEASES_URL } from "@/lib/desktop/downloads";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";
import "@/components/landing/pricing.css";
import "@/components/landing/download.css";

const TITLE = "Download Dekki for Mac, Windows and Linux";
const DESCRIPTION =
  "Get the Dekki desktop app for macOS, Windows and Linux. Study your flashcards offline, with decks and reviews that sync to the web and your phone.";
const SHARE_IMAGE = { url: "/brand/dekki-banner.png", width: 1200, height: 630 };

export const metadata: Metadata = {
  alternates: { canonical: "/download" },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/download", siteName: "Dekki", images: [SHARE_IMAGE], type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [SHARE_IMAGE.url] },
};

const HIGHLIGHTS = [
  {
    icon: "ri-wifi-off-line",
    title: "Study offline",
    body: "Your decks, schedule and pictures live on your computer. Review on a plane and everything syncs when you reconnect.",
  },
  {
    icon: "ri-refresh-line",
    title: "One account everywhere",
    body: "Reviews on your Mac or PC show up on the web and your phone within seconds, and the other way round.",
  },
  {
    icon: "ri-keyboard-line",
    title: "Built for the keyboard",
    body: "Move between Home, Decks and studying with shortcuts, and see how many cards are due on your dock or taskbar icon.",
  },
  {
    icon: "ri-download-cloud-2-line",
    title: "Always up to date",
    body: "The app updates itself in the background, so new features arrive without a reinstall.",
  },
];

const FAQS = [
  {
    q: "Is the desktop app free?",
    a: "Yes. The app is free to download, and it works with every plan, including the free Basic plan. Sign in with the same account you use on the web.",
  },
  {
    q: "Do I need an internet connection?",
    a: "Only to sign in and to sync. After that you can study offline, and your reviews sync to your other devices when you reconnect.",
  },
  {
    q: "Which computers does it run on?",
    a: "macOS 12 or later on Apple silicon and Intel Macs, Windows 10 or later, and most 64-bit Linux distributions.",
  },
  {
    q: "Is there a phone app?",
    a: IOS_APP.available
      ? "Yes. The iPhone and iPad app is on the App Store and syncs with the desktop and web apps."
      : "The iPhone and iPad app is coming soon. Until then, Dekki works in your phone's browser.",
  },
  {
    q: "How do updates work?",
    a: "The app checks for updates and installs them in the background. Older versions and release notes are on GitHub.",
  },
];

export default async function DownloadPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const appHref = user ? "/dashboard" : "/signup";

  return (
    <div className="lp-root">
      <PageStructuredData path="/download" name="Download" title={TITLE} description={DESCRIPTION} faqs={FAQS} />
      <MarketingNav user={user} current="download" />

      <main>
        <header className="pricing-hero">
          <FadeIn className="lp-container pricing-hero-copy">
            <h1 className="pricing-title">Study offline on your Mac, PC or Linux machine.</h1>
            <p className="pricing-subtitle">
              The desktop app keeps your decks on your computer, syncs with the web and your phone, and works without
              a connection.
            </p>
          </FadeIn>
        </header>

        <div className="lp-container">
          <FadeIn delay={0.1} className="pricing-stage download-stage">
            <ScenePhoto name="morning" priority />
            <section aria-label="Download Dekki">
              <DownloadCards />
            </section>
          </FadeIn>
          <p className="download-note">
            Looking for an older version or release notes? See{" "}
            <a href={DESKTOP_RELEASES_URL} target="_blank" rel="noreferrer">
              all releases on GitHub
            </a>
            .
          </p>
        </div>

        <section className="lp-features lp-section" aria-labelledby="why-desktop">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 id="why-desktop" className="lp-section-title">Why use the desktop app</h2>
              <p className="lp-section-sub">
                The same Dekki as on the web, with your decks kept on your computer so nothing waits on a connection.
              </p>
            </Reveal>
            <div className="lp-points download-points">
              {HIGHLIGHTS.map((item, i) => (
                <Reveal className="lp-bento-cell" delay={(i % 2) * 0.05} key={item.title}>
                  <span className="lp-bento-icon">
                    <i className={item.icon} aria-hidden />
                  </span>
                  <h3 className="lp-bento-title">{item.title}</h3>
                  <p className="lp-bento-text">{item.body}</p>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-how lp-section" aria-labelledby="also-on">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 id="also-on" className="lp-section-title">Other ways to use Dekki</h2>
            </Reveal>
            <Reveal className="download-elsewhere-grid">
              <article className="download-elsewhere-card">
                <i className="ri-smartphone-line" aria-hidden />
                <h3>iPhone and iPad</h3>
                <p>Review between classes, even offline.</p>
                <IosAppAction className="btn btn-secondary btn-sm" />
              </article>
              <article className="download-elsewhere-card">
                <i className="ri-global-line" aria-hidden />
                <h3>Web</h3>
                <p>Nothing to install. Works in any modern browser.</p>
                <Link href={appHref} className="btn btn-secondary btn-sm">
                  Open Dekki
                </Link>
              </article>
              <article className="download-elsewhere-card">
                <i className="ri-chat-smile-2-line" aria-hidden />
                <h3>ChatGPT, Claude and Cursor</h3>
                <p>Save cards from a conversation and get quizzed on what&apos;s due. Pro plan.</p>
                <Link href={INTEGRATIONS_PAGE} className="btn btn-secondary btn-sm">
                  Set up
                </Link>
              </article>
            </Reveal>
          </div>
        </section>

        <section className="lp-faq lp-section">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 className="lp-section-title">Questions about the apps</h2>
            </Reveal>
            <Reveal>
              <div className="lp-faq-list">
                {FAQS.map((faq) => (
                  <details key={faq.q} className="lp-faq-item">
                    <summary className="lp-faq-q">
                      {faq.q}
                      <i className="ri-add-line" aria-hidden />
                    </summary>
                    <div className="lp-faq-a">{faq.a}</div>
                  </details>
                ))}
              </div>
            </Reveal>
          </div>
        </section>

        <section className="lp-cta">
          <div className="lp-container">
            <Reveal>
              <div className="lp-cta-panel">
                <ScenePhoto name="dusk" />
                <h2 className="lp-cta-title">Your decks, on every device.</h2>
                <Link href={appHref} className="btn lp-btn-lg lp-btn-on-scene">
                  {user ? "Open Dekki" : "Create your free account"}
                </Link>
              </div>
            </Reveal>
          </div>
        </section>
      </main>

      <MarketingFooter user={user} />
    </div>
  );
}
