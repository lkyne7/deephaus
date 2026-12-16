import type { Metadata } from "next";
import Link from "next/link";
import { CreateDemo } from "@/components/landing/create-demo";
import { MarketingFooter, MarketingNav } from "@/components/landing/marketing-chrome";
import { Reveal } from "@/components/landing/reveal";
import { ScenePhoto } from "@/components/landing/scene-photo";
import { PageStructuredData } from "@/components/landing/structured-data";
import { StudyDeck } from "@/components/landing/study-deck";
import { FadeIn } from "@/components/motion/fade-in";
import type { SearchPage } from "@/lib/site/search-pages";
import { createClient } from "@/lib/supabase/server";
import "@/components/landing/landing.css";

const SHARE_IMAGE = { url: "/brand/dekki-banner.png", width: 1200, height: 630 };

/** The head tags for one of the pages in lib/site/search-pages.ts. */
export function searchPageMetadata(page: SearchPage): Metadata {
  const path = `/${page.slug}`;
  return {
    alternates: { canonical: path },
    title: page.title,
    description: page.description,
    openGraph: {
      title: page.title,
      description: page.description,
      url: path,
      siteName: "Dekki",
      images: [SHARE_IMAGE],
      type: "website",
    },
    twitter: {
      card: "summary_large_image",
      title: page.title,
      description: page.description,
      images: [SHARE_IMAGE.url],
    },
  };
}

/**
 * A landing page written for one search. The same parts as the home page, in
 * the same order: the claim and a picture, what you get, the steps, the
 * questions, and the way in.
 */
export async function SearchLandingPage({ page }: { page: SearchPage }) {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const primaryHref = user ? "/create" : "/signup";

  const actions = (
    <div className="lp-hero-ctas">
      <Link href={primaryHref} className="btn btn-primary lp-btn-lg">
        Create your first deck
      </Link>
      <Link href="/pricing" className="btn btn-secondary lp-btn-lg">
        See pricing
      </Link>
    </div>
  );

  return (
    <div className="lp-root">
      <PageStructuredData
        path={`/${page.slug}`}
        name={page.label}
        title={page.title}
        description={page.description}
        faqs={page.faqs}
      />
      <MarketingNav user={user} current="other" />

      <main>
        {page.visual === "deck" ? (
          <header className="lp-hero">
            <div className="lp-container">
              <div className="lp-hero-inner">
                <FadeIn className="lp-hero-copy">
                  <h1 className="lp-headline lp-headline--page">{page.heading}</h1>
                  <p className="lp-hero-sub">{page.lead}</p>
                  {actions}
                </FadeIn>
                <FadeIn delay={0.12} className="lp-hero-stage">
                  <ScenePhoto name="haze" priority />
                  <StudyDeck />
                </FadeIn>
              </div>
            </div>
          </header>
        ) : (
          <header className="lp-hero lp-hero--wide">
            <div className="lp-container">
              <FadeIn className="lp-hero-copy lp-hero-copy--center">
                <h1 className="lp-headline lp-headline--page">{page.heading}</h1>
                <p className="lp-hero-sub">{page.lead}</p>
                {actions}
              </FadeIn>
              <FadeIn delay={0.12} className="lp-create-stage">
                <ScenePhoto name="morning" priority />
                <CreateDemo />
              </FadeIn>
            </div>
          </header>
        )}

        <section className="lp-features lp-section">
          <div className="lp-container">
            <div className="lp-points">
              {page.points.map((point, i) => (
                <Reveal className="lp-bento-cell" delay={(i % 2) * 0.05} key={point.title}>
                  <span className="lp-bento-icon">
                    <i className={point.icon} aria-hidden />
                  </span>
                  <h2 className="lp-bento-title">{point.title}</h2>
                  <p className="lp-bento-text">{point.body}</p>
                </Reveal>
              ))}
            </div>
          </div>
        </section>

        <section className="lp-how lp-section">
          <div className="lp-container">
            <Reveal className="lp-section-head lp-section-head--tight">
              <h2 className="lp-section-title">{page.stepsTitle}</h2>
            </Reveal>
            <Reveal>
              <ol className="lp-steps">
                {page.steps.map((step) => (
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

        <section className="lp-faq lp-section">
          <div className="lp-container">
            <Reveal className="lp-section-head">
              <h2 className="lp-section-title">Questions, answered</h2>
            </Reveal>
            <Reveal>
              <div className="lp-faq-list">
                {page.faqs.map((faq) => (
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
                <h2 className="lp-cta-title">{page.closing}</h2>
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
