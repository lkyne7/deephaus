import type { Metadata } from "next";
import Link from "next/link";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { MemoryCurve } from "@/components/landing/memory-curve";
import { Reveal } from "@/components/landing/reveal";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { PageStructuredData } from "@/components/landing/structured-data";
import { StudyDeck } from "@/components/landing/study-deck";
import { FadeIn } from "@/components/motion/fade-in";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";

/*
 * A plain guide to spaced repetition, for people who have never met the term.
 * Each research claim names its study, and the studies are listed at the foot
 * with links; check any new claim against its source before adding it.
 */

const PATH = "/spaced-repetition";
const HEADLINE = "What is spaced repetition?";
const TITLE = "What Is Spaced Repetition? A Plain-English Guide | Dekki";
const DESCRIPTION =
  "Spaced repetition explained simply: why you forget, why spreading reviews out beats cramming, and how to start with flashcards in a few minutes a day.";
const PUBLISHED = "2026-12-14";
const SHARE_IMAGE = { url: "/brand/dekki-banner.png", width: 1200, height: 630 };

export const metadata: Metadata = {
  alternates: { canonical: PATH },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: {
    title: TITLE,
    description: DESCRIPTION,
    url: PATH,
    siteName: "Dekki",
    images: [SHARE_IMAGE],
    type: "article",
    publishedTime: PUBLISHED,
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: DESCRIPTION,
    images: [SHARE_IMAGE.url],
  },
};

const GRADES = [
  { label: "Again", body: "You didn't remember. The card comes back in a few minutes.", tone: "again" },
  { label: "Hard", body: "You got it, with effort. The next gap grows a little.", tone: "hard" },
  { label: "Good", body: "You remembered. The next gap grows.", tone: "good" },
  { label: "Easy", body: "It came instantly. The next gap grows a lot.", tone: "easy" },
] as const;

const HABITS = [
  {
    title: "Make small cards",
    body: "One fact or idea per card. “What does ATP synthase make?” beats a card with a whole page on the back.",
  },
  {
    title: "Review what's due each day",
    body: "A few minutes daily works better than an hour once a week. Missed a day? The cards wait for you.",
  },
  {
    title: "Rate honestly",
    body: "Press Again when you didn't know it. The schedule only works if it knows what you actually forgot.",
  },
  {
    title: "Add new cards a few at a time",
    body: "Each new card brings future reviews with it. A steady handful a day keeps sessions short.",
  },
];

const FAQS = [
  {
    q: "How often should I review?",
    a: "Once a day is ideal, and a session is usually a few minutes per deck. You don't need to work out when to review each card: a spaced repetition app shows you the ones that are due today.",
  },
  {
    q: "Does spaced repetition work if my exam is next week?",
    a: "Yes, though there is less room for the gaps to grow. Reviews just sit closer together. In Dekki you can add the exam date and it plans each day so everything has been reviewed in time.",
  },
  {
    q: "What is the forgetting curve?",
    a: "The way memory of something new fades over time: quickly at first, then more slowly. Hermann Ebbinghaus first measured it in experiments on himself, published in 1885. Spaced repetition times each review to land before the curve drops too far.",
  },
  {
    q: "Is spaced repetition the same as active recall?",
    a: "They are two ideas that work together. Active recall means pulling an answer from memory instead of rereading it. Spaced repetition decides when to do that. Flashcards reviewed on a schedule do both.",
  },
  {
    q: "Do I need Anki to use spaced repetition?",
    a: "No. Anki is one well-known app for it. Dekki uses FSRS-7, a state-of-the-art open-source scheduling algorithm, can write your flashcards with AI, and imports and exports Anki decks.",
  },
];

const SOURCES = [
  {
    cite: "Ebbinghaus, H. (1885). Über das Gedächtnis. Translated as Memory: A Contribution to Experimental Psychology (1913).",
    href: "https://psychclassics.yorku.ca/Ebbinghaus/index.htm",
  },
  {
    cite: "Cepeda, N. J., Pashler, H., Vul, E., Wixted, J. T., & Rohrer, D. (2006). Distributed practice in verbal recall tasks: A review and quantitative synthesis. Psychological Bulletin, 132(3), 354–380.",
    href: "https://pubmed.ncbi.nlm.nih.gov/16719566/",
  },
  {
    cite: "Roediger, H. L., & Karpicke, J. D. (2006). Test-enhanced learning: Taking memory tests improves long-term retention. Psychological Science, 17(3), 249–255.",
    href: "https://pubmed.ncbi.nlm.nih.gov/16507066/",
  },
];

export default async function SpacedRepetitionGuide() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const primaryHref = user ? "/create" : "/signup";

  return (
    <div className="lp-root">
      <PageStructuredData
        path={PATH}
        name="Spaced repetition"
        title={TITLE}
        description={DESCRIPTION}
        faqs={FAQS}
        article={{ headline: HEADLINE, published: PUBLISHED }}
      />
      <MarketingNav user={user} current="other" />

      <main>
        <article className="lp-guide">
          <header className="lp-guide-head">
            <div className="lp-container">
              <FadeIn className="lp-guide-intro">
                <h1 className="lp-headline lp-headline--page">{HEADLINE}</h1>
                <p className="lp-guide-lead">
                  Spaced repetition is a way of studying where you review each thing just before you&apos;d forget it.
                  Every review makes the memory last longer, so the gaps between reviews keep growing: a day, then
                  three, then a week, then a month.
                </p>
              </FadeIn>
              <FadeIn delay={0.1}>
                <figure className="lp-guide-figure">
                  <MemoryCurve />
                  <figcaption>
                    An illustration of the forgetting curve. Left alone, a memory fades. Each well-timed review brings
                    it back, and it fades more slowly every time.
                  </figcaption>
                </figure>
              </FadeIn>
            </div>
          </header>

          <div className="lp-container">
            <div className="lp-guide-body">
              <section>
                <h2>Why you forget</h2>
                <p>
                  Memory of something new fades fast at first, then more slowly. Hermann Ebbinghaus measured this in
                  1885 by learning lists of nonsense syllables and testing himself at intervals afterwards. The shape
                  he found is now called the <strong>forgetting curve</strong>.
                </p>
                <p>
                  Forgetting isn&apos;t a sign you studied badly. It&apos;s what memory does with anything it
                  isn&apos;t asked for again. The question is when to ask.
                </p>
              </section>

              <section>
                <h2>Why spreading reviews out beats cramming</h2>
                <p>
                  Cramming can get you through tomorrow&apos;s quiz, but most of it is gone a few weeks later. A 2006
                  review of 317 experiments by Cepeda and colleagues found that spreading study sessions out leads
                  to better long-term memory than packing the same study into one sitting.
                </p>
                <p>
                  Spaced repetition takes that further. Each time you successfully remember something, the next
                  review can wait longer, so a card you know well might come back in a month, while one you keep
                  missing comes back tomorrow. Your time goes to the things you&apos;re about to forget.
                </p>
              </section>

              <section>
                <h2>Why flashcards: active recall</h2>
                <p>
                  Rereading notes feels productive because the material looks familiar. But recognizing something
                  isn&apos;t the same as being able to recall it. A flashcard makes you pull the answer from memory
                  before you see it, and that effort is what makes it stick. This is called{" "}
                  <strong>active recall</strong>.
                </p>
                <p>
                  In a well-known 2006 study, Roediger and Karpicke had students either reread a passage or test
                  themselves on it. A week later, the students who had tested themselves remembered more, even
                  though the rereaders had felt more confident.
                </p>
              </section>

              <section>
                <h2>How the gaps are chosen</h2>
                <p>
                  After you answer a card, you rate how well you remembered it. The rating sets when you see it next:
                </p>
                <ul className="lp-guide-grades">
                  {GRADES.map((grade) => (
                    <li key={grade.label} className={`lp-guide-grade lp-guide-grade--${grade.tone}`}>
                      <span className="lp-guide-grade-name">{grade.label}</span>
                      <span>{grade.body}</span>
                    </li>
                  ))}
                </ul>
                <p>
                  Early spaced repetition apps grew every gap by a simple formula. Newer schedulers like{" "}
                  <strong>FSRS</strong> (Free Spaced Repetition Scheduler) learn from your own review history to
                  predict when you&apos;re about to forget each card. Dekki uses FSRS-7, a state-of-the-art open-source scheduling algorithm.
                </p>
              </section>

              <section>
                <h2>How to start</h2>
                <ol className="lp-guide-habits">
                  {HABITS.map((habit) => (
                    <li key={habit.title}>
                      <h3>{habit.title}</h3>
                      <p>{habit.body}</p>
                    </li>
                  ))}
                </ol>
              </section>
            </div>
          </div>

          <section className="lp-guide-try">
            <div className="lp-container">
              <Reveal className="lp-guide-try-inner">
                <div className="lp-guide-try-copy">
                  <h2 className="lp-section-title">Try it without making a single card</h2>
                  <p>
                    Give Dekki your notes, a PDF or a lecture. It writes the flashcards, then schedules every review
                    for you.
                  </p>
                  <div className="lp-hero-ctas">
                    <Link href={primaryHref} className="btn btn-primary lp-btn-lg">
                      Create your first deck
                    </Link>
                    <Link href="/" className="btn btn-secondary lp-btn-lg">
                      See how Dekki works
                    </Link>
                  </div>
                </div>
                <div className="lp-hero-stage">
                  <ScenePhoto name="haze" />
                  <StudyDeck />
                </div>
              </Reveal>
            </div>
          </section>

          <section className="lp-faq lp-section">
            <div className="lp-container">
              <Reveal className="lp-section-head">
                <h2 className="lp-section-title">Questions, answered</h2>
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

          <footer className="lp-guide-sources">
            <div className="lp-container">
              <h2>Sources</h2>
              <ol>
                {SOURCES.map((source) => (
                  <li key={source.href}>
                    {source.cite}{" "}
                    <a href={source.href} rel="noopener" target="_blank">
                      Read it
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </footer>
        </article>

        <section className="lp-cta">
          <div className="lp-container">
            <Reveal>
              <div className="lp-cta-panel">
                <ScenePhoto name="dusk" />
                <h2 className="lp-cta-title">Start with today&apos;s notes.</h2>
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
