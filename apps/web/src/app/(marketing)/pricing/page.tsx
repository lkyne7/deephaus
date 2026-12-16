import type { Metadata } from "next";
import Link from "next/link";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { Reveal } from "@/components/landing/reveal";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { PageStructuredData } from "@/components/landing/structured-data";
import { FadeIn } from "@/components/motion/fade-in";
import { PLANS } from "@/lib/site/plans";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";
import "@/components/landing/pricing.css";

const TITLE = "Pricing: Free AI Flashcards, Plus and Pro Plans | Dekki";
const DESCRIPTION =
  "Dekki is free to start: unlimited flashcards, spaced repetition and Anki import and export. Plus (US$9.99) and Pro (US$19.99) add more AI card writing.";
const SHARE_IMAGE = { url: "/brand/dekki-banner.png", width: 1200, height: 630 };

export const metadata: Metadata = {
  alternates: { canonical: "/pricing" },
  title: TITLE,
  description: DESCRIPTION,
  openGraph: { title: TITLE, description: DESCRIPTION, url: "/pricing", siteName: "Dekki", images: [SHARE_IMAGE], type: "website" },
  twitter: { card: "summary_large_image", title: TITLE, description: DESCRIPTION, images: [SHARE_IMAGE.url] },
};

type Cell = boolean | string;

/** The comparison, in groups; lib/billing/plans.ts decides what each plan includes. */
const MATRIX: { group: string; rows: [string, Cell, Cell, Cell][] }[] = [
  {
    group: "Studying",
    rows: [
      ["Unlimited flashcards and decks", true, true, true],
      ["Spaced repetition with FSRS-7", true, true, true],
      ["Exam study plans", true, true, true],
      ["Anki import and export", true, true, true],
      ["Advanced analytics", false, true, true],
    ],
  },
  {
    group: "AI",
    rows: [
      ["AI usage each month", "Standard", "20× Basic", "50× Basic"],
      ["Video transcription", true, true, true],
      ["Cloud sources", false, true, true],
      ["Automatic image occlusion", false, true, true],
      ["Priority processing", false, false, true],
      ["Connect ChatGPT, Claude or Cursor (MCP)", false, false, true],
    ],
  },
  {
    group: "Price",
    rows: [
      ["Monthly", "Free", "US$9.99", "US$19.99"],
      ["Yearly", "Free", "US$99.99", "US$199.99"],
    ],
  },
];

const FAQS = [
  {
    q: "Is the free plan really free?",
    a: "Yes. Basic has no time limit and needs no credit card. You can make as many flashcards as you like, study them with spaced repetition, import and export Anki decks, and use the AI up to a monthly limit.",
  },
  {
    q: "What counts toward the AI usage limit?",
    a: "Work the AI does for you, such as writing cards and explaining them while you study. Higher quality levels use more of the limit per card. Limits reset every month, and Settings shows how much of yours you've used.",
  },
  {
    q: "What happens to my cards if I cancel?",
    a: "They stay. Your decks, review history and exports keep working on Basic. Only the higher AI limit and the paid features end.",
  },
  {
    q: "Is there a discount for paying yearly?",
    a: "Yes. Plus is US$99.99 a year and Pro is US$199.99 a year, about two months free compared with paying monthly.",
  },
  {
    q: "Which currency are prices in, and is tax included?",
    a: "Prices are in US dollars. Taxes, if they apply where you live, are calculated at checkout.",
  },
  {
    q: "Can I cancel any time?",
    a: "Yes. Subscriptions renew automatically until you cancel, and you can cancel from your billing settings.",
  },
];

export default async function PricingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const paidHref = user ? "/settings/billing" : "/signup";
  const freeHref = user ? "/dashboard" : "/signup";

  return (
    <div className="lp-root">
      <PageStructuredData path="/pricing" name="Pricing" title={TITLE} description={DESCRIPTION} faqs={FAQS} />
      <MarketingNav user={user} current="pricing" />

      <main>
        <header className="pricing-hero">
          <FadeIn className="lp-container pricing-hero-copy">
            <h1 className="pricing-title">Study for free. Add more AI when you need it.</h1>
            <p className="pricing-subtitle">
              Making cards, spaced repetition and Anki import stay free. Paid plans raise how much the AI can do
              for you each month.
            </p>
          </FadeIn>
        </header>

        <div className="lp-container">
          <FadeIn delay={0.1} className="pricing-stage">
            <ScenePhoto name="haze" priority />
            <section className="pricing-grid" aria-label="Dekki plans">
              {PLANS.map((plan) => (
                <article className={`pricing-card${plan.featured ? " pricing-card-featured" : ""}`} key={plan.key}>
                  {plan.featured ? (
                    <span className="pricing-popular dh-pill dh-pill--accent">Most popular</span>
                  ) : null}
                  <h2 className="pricing-plan">{plan.name}</h2>
                  <p className="pricing-plan-copy">{plan.summary}</p>
                  <div className="pricing-price">
                    <strong>{plan.price}</strong>
                    <span>{plan.cadence}</span>
                  </div>
                  <p className="pricing-annual">{plan.yearly}</p>
                  <Link
                    href={plan.key === "basic" ? freeHref : paidHref}
                    className={`btn ${plan.featured ? "btn-primary" : "btn-secondary"}`}
                  >
                    {plan.key === "basic" ? "Start free" : `Choose ${plan.name}`}
                  </Link>
                  <ul className="pricing-features">
                    {plan.features.map((feature) => (
                      <li key={feature}>
                        <i className="ri-check-line" aria-hidden />
                        <span>{feature}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              ))}
            </section>
          </FadeIn>
        </div>

        <section className="pricing-matrix-section" aria-labelledby="compare-title">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 id="compare-title" className="lp-section-title">Compare plans</h2>
              <p className="lp-section-sub">
                The study system is the same on every plan. Your cards, schedule and exports never depend on paying.
              </p>
            </Reveal>
            <div className="pricing-matrix-wrap">
              <table className="pricing-matrix">
                <colgroup>
                  <col className="pricing-matrix-label" />
                  <col />
                  <col />
                  <col />
                </colgroup>
                <thead>
                  <tr>
                    <th scope="col">
                      <span className="sr-only">Feature</span>
                    </th>
                    {PLANS.map((plan) => (
                      <th scope="col" key={plan.key}>
                        <span className="pricing-matrix-plan">{plan.name}</span>
                        <span className="pricing-matrix-price">
                          {plan.key === "basic" ? "Free" : `${plan.price}/mo`}
                        </span>
                      </th>
                    ))}
                  </tr>
                </thead>
                {MATRIX.map(({ group, rows }) => (
                  <tbody key={group}>
                    <tr className="pricing-matrix-group">
                      <th scope="colgroup" colSpan={4}>
                        {group}
                      </th>
                    </tr>
                    {rows.map(([feature, ...values]) => (
                      <tr key={feature}>
                        <th scope="row">{feature}</th>
                        {values.map((value, index) => (
                          <td key={PLANS[index].key}>
                            {value === true ? (
                              <>
                                <i className="ri-check-line" aria-hidden />
                                <span className="sr-only">Included</span>
                              </>
                            ) : value === false ? (
                              <>
                                <i className="ri-subtract-line pricing-matrix-no" aria-hidden />
                                <span className="sr-only">Not included</span>
                              </>
                            ) : value.startsWith("US$") ? (
                              <>
                                US$<wbr />
                                {value.slice(3)}
                              </>
                            ) : (
                              value
                            )}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                ))}
              </table>
            </div>
            <p className="pricing-note">
              Prices in US dollars. AI usage limits reset monthly, and Settings shows how much of yours you&apos;ve
              used. Higher quality levels use more of your limit per card. Taxes, if applicable, are calculated during
              checkout. Subscriptions renew automatically until cancelled.
            </p>
          </div>
        </section>

        <section className="lp-faq lp-section">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 className="lp-section-title">Questions about plans</h2>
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
                <h2 className="lp-cta-title">Start free. Upgrade when you need more.</h2>
                <Link href={freeHref} className="btn lp-btn-lg lp-btn-on-scene">
                  Create your first deck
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
