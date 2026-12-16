import { Fragment } from "react";
import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { isOnboardingCompleted } from "@/lib/onboarding/metadata";
import { createClient } from "@/lib/supabase/server";
import { StudyDeck } from "@/components/landing/study-deck";
import { CreateDemo } from "@/components/landing/create-demo";
import { MemoryCurve } from "@/components/landing/memory-curve";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { LandingStructuredData } from "@/components/landing/structured-data";
import { Reveal } from "@/components/landing/reveal";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { PlatformCards } from "@/components/landing/platform-cards";
import { IOS_APP } from "@/lib/apps";
import { FadeIn } from "@/components/motion/fade-in";
import "@/components/landing/landing.css";

// What a search result shows. The page's headline is for people already here;
// these say plainly what Dekki is, in the words people search with.
const TITLE = "Dekki: AI Flashcard Maker with Spaced Repetition";
const DESCRIPTION =
  "Turn notes, PDFs and lectures into flashcards with AI, then study them with FSRS spaced repetition. Free to start, with Anki import and export.";
const SHARE_IMAGE = { url: "/brand/dekki-banner.png", width: 1200, height: 630 };

export const metadata: Metadata = {
  alternates: { canonical: "/" },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: "/",
    siteName: "Dekki",
    images: [SHARE_IMAGE],
    type: "website",
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [SHARE_IMAGE.url],
  },
};

export default async function LandingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();

  // Signed-in visitors who type the address, open a bookmark or come from
  // another site go straight to the app. Links inside the marketing site
  // (Pricing → "How it works") are same-origin, so they still show this page.
  if (user && (await headers()).get("sec-fetch-site") !== "same-origin") {
    redirect(isOnboardingCompleted(user) ? "/dashboard" : "/onboarding");
  }

  const primaryHref = user ? "/create" : "/signup";

  return (
    <div className="lp-root">
      <LandingStructuredData description={DESCRIPTION} faqs={faqs} />
      <MarketingNav user={user} current="home" />

      <main>

      {/* ------------------------------------------------ Hero */}
      <header className="lp-hero">
        <div className="lp-container">
          <div className="lp-hero-inner">
            <FadeIn className="lp-hero-copy">
              <h1 className="lp-headline">
                Your notes already know <em className="lp-headline-accent">what to ask you.</em>
              </h1>
              <p className="lp-hero-sub">
                Paste notes, a PDF or a lecture. Dekki writes the flashcards, then uses spaced repetition to bring each
                one back right before you&apos;d forget it.
              </p>
              <div className="lp-hero-ctas">
                <Link href={primaryHref} className="btn btn-primary lp-btn-lg">
                  Create your first deck
                </Link>
                <Link href="#how" className="btn btn-secondary lp-btn-lg">
                  See how it works
                </Link>
              </div>
              <p className="lp-hero-trust">Free to start. Works with Anki.</p>
            </FadeIn>
            <FadeIn delay={0.12} className="lp-hero-stage">
              <ScenePhoto name="haze" priority />
              <StudyDeck />
            </FadeIn>
          </div>
        </div>
      </header>

      {/* ------------------------------------------------ Sources */}
      <section className="lp-strip" aria-label="Supported study sources">
        <div className="lp-strip-chips">
          {sources.map((label) => (
            <span className="lp-strip-chip" key={label}>{label}</span>
          ))}
        </div>
      </section>

      {/* ------------------------------------------------ How it works */}
      <section id="how" className="lp-how lp-section">
        <div className="lp-container">
          <Reveal className="lp-section-head">
            <h2 className="lp-section-title">Hand over your notes. Get back a deck.</h2>
            <p className="lp-section-sub">
              Add what you&apos;re studying and ask for cards in plain words. Dekki reads the material, writes one idea
              per card, and keeps every card editable beside the chat.
            </p>
          </Reveal>
          <Reveal className="lp-create-stage">
            <ScenePhoto name="morning" />
            <CreateDemo />
          </Reveal>
          <Reveal>
            <ol className="lp-steps">
              {steps.map((step) => (
                <li className="lp-step" key={step.title}>
                  <span className="lp-step-num">
                    <i className={step.icon} aria-hidden />
                  </span>
                  <h3 className="lp-step-title">{step.title}</h3>
                  <p className="lp-step-text">{step.body}</p>
                </li>
              ))}
            </ol>
          </Reveal>
        </div>
      </section>

      {/* ------------------------------------------------ What spaced repetition is */}
      {/* For anyone who has never met the term: what it means, in a picture and two short paragraphs. */}
      <section id="spaced-repetition" className="lp-srs lp-section">
        <div className="lp-container lp-srs-inner">
          <Reveal className="lp-srs-copy">
            <h2 className="lp-section-title">What is spaced repetition?</h2>
            <p className="lp-srs-text">
              Most of what you learn fades within days. Spaced repetition brings each card back right before you&apos;d
              forget it.
            </p>
            <p className="lp-srs-text">
              Each time you remember, the memory lasts longer, so the gaps between reviews grow: a day, then three, then a
              week, then a month. Dekki works out every gap for you.
            </p>
            <Link href="/spaced-repetition" className="lp-srs-link">
              Read the guide to spaced repetition
            </Link>
          </Reveal>
          <Reveal className="lp-srs-figure" delay={0.08}>
            <MemoryCurve />
          </Reveal>
        </div>
      </section>

      {/* ------------------------------------------------ Feature bento */}
      <section id="features" className="lp-features lp-section">
        <div className="lp-container">
          <Reveal className="lp-section-head">
            <h2 className="lp-section-title">Everything between &ldquo;I have notes&rdquo; and &ldquo;I know this&rdquo;</h2>
            <p className="lp-section-sub">
              Making the cards is only the start. Dekki plans your reviews, helps when you&apos;re stuck, and never locks
              your decks in.
            </p>
          </Reveal>

          <div className="lp-bento">
            <Reveal className="lp-bento-cell lp-span-7">
              <span className="lp-bento-icon"><i className="ri-brain-line" aria-hidden /></span>
              <h3 className="lp-bento-title">Reviews timed to your memory</h3>
              <p className="lp-bento-text">
                Rate how well you remembered each card: Again, Hard, Good or Easy. What you know comes back less often
                and what slips comes back sooner, so a few minutes a day keeps a whole deck fresh. Powered by FSRS-7,
                a state-of-the-art open-source scheduling algorithm.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-timeline" aria-label="Review intervals growing over time">
                  {intervals.map((label, i) => (
                    <Fragment key={label}>
                      {i > 0 && <span className="lp-timeline-gap" aria-hidden />}
                      <span className="lp-timeline-stop">
                        <span className="lp-timeline-dot" aria-hidden />
                        <span className="lp-timeline-label">{label}</span>
                      </span>
                    </Fragment>
                  ))}
                </div>
              </div>
            </Reveal>

            <Reveal className="lp-bento-cell lp-span-5" delay={0.05}>
              <span className="lp-bento-icon"><i className="ri-calendar-event-line" aria-hidden /></span>
              <h3 className="lp-bento-title">A plan for exam day</h3>
              <p className="lp-bento-text">
                Add the date and what it covers, and Dekki plans each day until then. Reviews move closer together as
                the exam nears, so everything has been seen in time.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-heatmap" aria-label="Study intensity ramping toward an exam">
                  <div className="lp-heatmap-grid">
                    {heatmap.map((v, i) => (
                      <span
                        key={i}
                        className="lp-heatmap-cell"
                        style={{
                          background:
                            v === 0
                              ? "var(--bg-surface-2)"
                              : `color-mix(in srgb, var(--accent) ${18 + v * 20}%, var(--bg-surface-2))`,
                        }}
                      />
                    ))}
                  </div>
                  <span className="lp-heatmap-flag">
                    <i className="ri-flag-2-fill" aria-hidden />
                    <span>Exam day</span>
                  </span>
                </div>
              </div>
            </Reveal>

            <Reveal className="lp-bento-cell lp-span-5" delay={0.05}>
              <span className="lp-bento-icon"><i className="ri-download-2-line" aria-hidden /></span>
              <h3 className="lp-bento-title">Never locked in</h3>
              <p className="lp-bento-text">
                Import Anki decks with their images and, if you like, their review history. Bring in Quizlet sets
                too. Export any deck as a real <code>.apkg</code> file whenever you want.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-export-file">
                  <span className="lp-export-file-icon"><i className="ri-archive-2-line" aria-hidden /></span>
                  <span className="lp-export-file-meta">
                    <span className="lp-export-file-name">cardiology_block_3.apkg</span>
                    <span className="lp-export-file-size">248 cards</span>
                  </span>
                  <i className="ri-download-line" aria-hidden />
                </div>
              </div>
            </Reveal>

            <Reveal className="lp-bento-cell lp-span-7" delay={0.08}>
              <span className="lp-bento-icon"><i className="ri-team-line" aria-hidden /></span>
              <h3 className="lp-bento-title">Community decks</h3>
              <p className="lp-bento-text">
                Browse shared decks for exams, languages and certifications, and add one someone already perfected.
                When it&apos;s updated, your copy follows and your progress stays.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-community-stack">
                  <span className="lp-community-deck"><i className="ri-stack-line" aria-hidden /> USMLE Step 1</span>
                  <span className="lp-community-deck"><i className="ri-stack-line" aria-hidden /> JLPT N3 Kanji</span>
                  <span className="lp-community-deck"><i className="ri-stack-line" aria-hidden /> AWS SAA</span>
                </div>
              </div>
            </Reveal>

            <Reveal className="lp-bento-cell lp-span-6">
              <span className="lp-bento-icon"><i className="ri-lightbulb-line" aria-hidden /></span>
              <h3 className="lp-bento-title">Help when you&apos;re stuck</h3>
              <p className="lp-bento-text">
                Ask for a hint before you reveal the answer, or have Dekki explain a card and answer your follow-up
                questions, without leaving the session.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-community-stack">
                  <span className="lp-community-deck"><i className="ri-lightbulb-line" aria-hidden /> Hint</span>
                  <span className="lp-community-deck"><i className="ri-question-answer-line" aria-hidden /> Explain</span>
                  <span className="lp-community-deck"><i className="ri-chat-3-line" aria-hidden /> Ask a follow-up</span>
                </div>
              </div>
            </Reveal>

            <Reveal className="lp-bento-cell lp-span-6" delay={0.05}>
              <span className="lp-bento-icon"><i className="ri-shapes-line" aria-hidden /></span>
              <h3 className="lp-bento-title">Every kind of card</h3>
              <p className="lp-bento-text">
                Question and answer, fill-in-the-blank, and image occlusion that hides the labels on a diagram.
                Formulas and chemical equations display properly.
              </p>
              <div className="lp-bento-visual">
                <div className="lp-community-stack">
                  <span className="lp-community-deck"><i className="ri-question-line" aria-hidden /> Question and answer</span>
                  <span className="lp-community-deck"><i className="ri-input-field" aria-hidden /> Fill in the blank</span>
                  <span className="lp-community-deck"><i className="ri-image-line" aria-hidden /> Image occlusion</span>
                </div>
              </div>
            </Reveal>

          </div>
        </div>
      </section>

      {/* ------------------------------------------------ Apps */}
      <section id="apps" className="lp-apps-section lp-section">
        <div className="lp-container">
          <Reveal className="lp-section-head">
            <h2 className="lp-section-title">One account, every device</h2>
            <p className="lp-section-sub">
              {IOS_APP.available
                ? "Study in your browser, on your computer or on your phone. Your decks and progress sync everywhere, and the desktop apps work offline."
                : "Study in your browser or on your computer, with the iPhone app coming soon. Your decks and progress sync everywhere, and the desktop apps work offline."}
            </p>
          </Reveal>
          <Reveal>
            <PlatformCards webHref={user ? "/dashboard" : "/signup"} />
          </Reveal>
        </div>
      </section>

      {/* ------------------------------------------------ FAQ */}
      <section id="faq" className="lp-faq lp-section">
        <div className="lp-container">
          <Reveal className="lp-section-head">
            <h2 className="lp-section-title">Questions, answered</h2>
          </Reveal>
          <Reveal>
            <div className="lp-faq-list">
              {faqs.map((f) => (
                <details key={f.q} className="lp-faq-item">
                  <summary className="lp-faq-q">
                    {f.q}
                    <i className="ri-add-line" aria-hidden />
                  </summary>
                  <div className="lp-faq-a">{f.a}</div>
                </details>
              ))}
            </div>
          </Reveal>
        </div>
      </section>

      {/* ------------------------------------------------ Final CTA */}
      <section className="lp-cta">
        <div className="lp-container">
          <Reveal>
            <div className="lp-cta-panel">
              <ScenePhoto name="dusk" />
              <h2 className="lp-cta-title">The best time to review was yesterday.</h2>
              <Link href={primaryHref} className="btn lp-btn-lg lp-btn-on-scene">
                Start studying free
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

const sources = [
  "Lecture notes",
  "PDF textbooks",
  "YouTube transcripts",
  "Notion pages",
  "Slide decks",
  "A topic prompt",
  "Existing Anki decks",
  "Quizlet sets",
  "Diagrams and figures",
];

const steps = [
  {
    icon: "ri-clipboard-line",
    title: "Add your material",
    body: "Paste notes, upload a PDF, slides or a video, add a YouTube or web link, or just name a topic.",
  },
  {
    icon: "ri-sparkling-2-line",
    title: "Ask for cards",
    body: "Say how many and what to focus on. Edit, delete or rewrite any card before you study.",
  },
  {
    icon: "ri-calendar-check-line",
    title: "Review a little each day",
    body: "Only the cards you're close to forgetting, usually a few minutes.",
  },
];

const intervals = ["Today", "1d", "3d", "7d", "16d", "35d"];

// 30 days of study ramping toward the exam (0 = rest day, 3 = max).
const heatmap = [
  0, 1, 0, 0, 1, 0, 1, 0, 1, 1,
  0, 1, 1, 1, 0, 1, 1, 2, 1, 2,
  2, 2, 2, 3, 2, 3, 3, 3, 3, 3,
];

// Collapsed on the page, so the answers can be complete: they are what search
// engines and AI assistants quote, and structured-data.tsx publishes them too.
const faqs = [
  {
    q: "What is spaced repetition?",
    a: "A way of studying where you review each thing just before you would forget it. Every successful review makes the memory last longer, so the gaps between reviews grow from a day to weeks and then months. A 2006 review of 317 experiments found that spreading study out like this beats cramming for remembering things in the long run.",
  },
  {
    q: "Why not just reread my notes?",
    a: "Rereading feels productive because the material looks familiar, but recognizing something is not the same as being able to recall it. Flashcards make you pull the answer from memory, and that effort is what makes it stick. In a well-known 2006 study, students who tested themselves remembered more of a passage a week later than students who reread it, even though the rereaders felt more confident.",
  },
  {
    q: "How long does it take each day?",
    a: "Usually a few minutes per deck. Dekki shows only the cards you are close to forgetting, plus a few new ones a day, and you choose how many new cards each deck adds. Missing a day is fine: the cards wait for you.",
  },
  {
    q: "What can I turn into flashcards?",
    a: "Notes, PDFs, slides, YouTube transcripts, Notion pages, or just a topic. Dekki's AI reads the material and writes one idea per card, as question and answer or fill-in-the-blank. Anki decks and Quizlet sets import as they are.",
  },
  {
    q: "Is Dekki an alternative to Anki?",
    a: "Yes, and it works alongside it. Dekki schedules reviews with FSRS-7, a state-of-the-art open-source scheduling algorithm, imports your Anki decks, and exports any deck as a .apkg file, so you can move between the two whenever you like.",
  },
  {
    q: "How does spaced repetition work in Dekki?",
    a: "You rate each card Again, Hard, Good or Easy. FSRS-7 uses your history to predict when you are about to forget a card and brings it back just before, so the gaps grow for what you know and shrink for what you don't.",
  },
  {
    q: "What if my exam is next week?",
    a: "Add the exam with its date and what it covers. Dekki works out what to study each day and brings reviews closer together as the date nears.",
  },
  {
    q: "Can I edit the flashcards the AI writes?",
    a: "Always. Cards appear beside the chat, where you can rewrite, delete or regenerate any of them, including rich text, LaTeX and cloze deletions.",
  },
  {
    q: "Which devices can I use?",
    a: `Any modern browser, plus desktop apps for macOS, Windows and Linux that work offline. ${
      IOS_APP.available ? "The iPhone and iPad app is on the App Store." : "The iPhone and iPad app is coming soon."
    } One account keeps your decks and reviews in sync.`,
  },
  {
    q: "Does it work with ChatGPT or Claude?",
    a: "On Pro, you can connect Dekki to ChatGPT, Claude or Cursor to save flashcards from a conversation and get quizzed on what's due.",
  },
  {
    q: "Is Dekki free?",
    a: "Basic is free: make flashcards by hand, study with spaced repetition, and use AI up to a monthly limit. Plus is US$9.99 a month with 20× the AI usage; Pro is US$19.99 a month with 50×.",
  },
];
