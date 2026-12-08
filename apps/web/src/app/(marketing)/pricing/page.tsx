import Link from "next/link";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";
import "@/components/landing/pricing.css";

export const metadata = {
  alternates: { canonical: "/pricing" },
  title: "Pricing | Dekki",
  description: "Choose a Dekki plan for AI-powered flashcards and adaptive study.",
};

const plans = [
  {
    name: "Basic",
    description: "Everything you need to make cards manually and study with FSRS.",
    monthly: "US$0",
    cadence: "forever",
    annual: "No credit card required",
    features: ["Unlimited manual flashcards", "Adaptive FSRS scheduling", "Anki import and export"],
    featured: false,
  },
  {
    name: "Plus",
    description: "20× the AI usage of Basic for regular classes and study projects.",
    monthly: "US$9.99",
    cadence: "per month",
    annual: "or US$99.99 billed yearly",
    features: [
      "Everything in Basic",
      "Cloud sources and automatic occlusion",
      "Advanced analytics and larger uploads",
    ],
    featured: true,
  },
  {
    name: "Pro",
    description: "Our highest AI usage limit for intensive study.",
    monthly: "US$19.99",
    cadence: "per month",
    annual: "or US$199.99 billed yearly",
    features: [
      "Everything in Plus",
      "50× the AI usage of Basic",
      "MCP access and highest queue priority",
    ],
    featured: false,
  },
] as const;

const matrix = [
  ["Manual flashcards and decks", true, true, true],
  ["Adaptive FSRS review scheduling", true, true, true],
  ["Anki import and export", true, true, true],
  ["AI usage limit", "Standard", "20× Basic", "50× Basic"],
  ["Cloud sources", false, true, true],
  ["Automatic occlusion", false, true, true],
  ["Advanced analytics", false, true, true],
  ["Priority processing", false, false, true],
  ["Video transcription", true, true, true],
  ["MCP access", false, false, true],
  ["Monthly subscription", false, "US$9.99", "US$19.99"],
  ["Annual subscription", false, "US$99.99", "US$199.99"],
] as const;

export default async function PricingPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const paidCtaHref = user ? "/settings/billing" : "/signup";
  const freeCtaHref = user ? "/dashboard" : "/signup";

  return (
    <div className="lp-root">
      <MarketingNav user={user} current="pricing" />

      <main>
        <header className="pricing-hero">
          <div className="lp-container pricing-hero-copy">
            <h1 className="pricing-title">Study for free. Add more AI when you need it.</h1>
            <p className="pricing-subtitle">
              Manual card creation and adaptive FSRS study stay free. Paid plans raise your AI
              usage limit.
            </p>
          </div>
        </header>

        <section className="lp-container pricing-grid" aria-label="Dekki plans">
          {plans.map((plan) => (
            <article
              className={`pricing-card${plan.featured ? " pricing-card-featured" : ""}`}
              key={plan.name}
            >
              {plan.featured ? <span className="pricing-popular dh-pill dh-pill--accent">Most popular</span> : null}
              <h2 className="pricing-plan">{plan.name}</h2>
              <p className="pricing-plan-copy">{plan.description}</p>
              <div className="pricing-price">
                <strong>{plan.monthly}</strong>
                <span>{plan.cadence}</span>
              </div>
              <p className="pricing-annual">{plan.annual}</p>
              <Link
                href={plan.name === "Basic" ? freeCtaHref : paidCtaHref}
                className={`btn ${plan.featured ? "btn-primary" : "btn-secondary"}`}
              >
                {plan.name === "Basic" ? "Start free" : `Choose ${plan.name}`}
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

        <section className="pricing-matrix-section">
          <div className="lp-container">
            <div className="lp-section-head">
              <h2 className="lp-section-title">The study system is included on every plan</h2>
              <p className="lp-section-sub">
                Your cards, scheduling, imports, and exports do not disappear when you use the free plan.
              </p>
            </div>
            <div className="pricing-matrix-wrap">
              <table className="pricing-matrix">
                <thead>
                  <tr>
                    <th scope="col">Feature</th>
                    <th scope="col">Basic</th>
                    <th scope="col">Plus</th>
                    <th scope="col">Pro</th>
                  </tr>
                </thead>
                <tbody>
                  {matrix.map(([feature, basic, plus, pro]) => (
                    <tr key={feature}>
                      <td>{feature}</td>
                      {[basic, plus, pro].map((value, index) => (
                        <td key={`${feature}-${index}`}>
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
                          ) : value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="pricing-note">
              Prices in Canadian dollars. AI usage limits reset monthly, and Settings shows how much
              of yours you&apos;ve used. Higher quality levels use more of your limit per card. Taxes,
              if applicable, are calculated during checkout.
              Subscriptions renew automatically until cancelled.
            </p>
          </div>
        </section>
      </main>

      <MarketingFooter user={user} />
    </div>
  );
}
