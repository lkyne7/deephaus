import { SITE_URL } from "@/lib/site/url";

/**
 * What the marketing pages tell search engines about themselves, as
 * schema.org data. Everything in it is also visible on the page.
 */

type Faq = { q: string; a: string };

const ORGANIZATION = { "@id": `${SITE_URL}/#organization` };
const WEBSITE = { "@id": `${SITE_URL}/#website` };

function faqPage(id: string, faqs: ReadonlyArray<Faq>) {
  return {
    "@type": "FAQPage",
    "@id": id,
    mainEntity: faqs.map((faq) => ({
      "@type": "Question",
      name: faq.q,
      acceptedAnswer: { "@type": "Answer", text: faq.a },
    })),
  };
}

function JsonLd({ graph }: { graph: object[] }) {
  const data = { "@context": "https://schema.org", "@graph": graph };
  return (
    <script
      type="application/ld+json"
      // "<" is escaped so no text in the data can close the script element.
      dangerouslySetInnerHTML={{ __html: JSON.stringify(data).replace(/</g, "\\u003c") }}
    />
  );
}

/** The landing page: who makes the app, what it is and costs, and its questions. */
export function LandingStructuredData({ description, faqs }: { description: string; faqs: ReadonlyArray<Faq> }) {
  return (
    <JsonLd
      graph={[
        { "@type": "Organization", ...ORGANIZATION, name: "Dekki", url: SITE_URL, logo: `${SITE_URL}/icon-512.png` },
        { "@type": "WebSite", ...WEBSITE, name: "Dekki", url: SITE_URL, publisher: ORGANIZATION, inLanguage: "en" },
        {
          "@type": "SoftwareApplication",
          "@id": `${SITE_URL}/#app`,
          name: "Dekki",
          url: SITE_URL,
          description,
          applicationCategory: "EducationalApplication",
          operatingSystem: "Web, macOS, Windows, Linux, iOS",
          publisher: ORGANIZATION,
          featureList: [
            "AI flashcard generation from notes, PDFs, slides and transcripts",
            "FSRS-7 spaced repetition scheduling",
            "Exam study plans",
            "Anki import and export",
            "Shared community decks",
          ],
          offers: [
            { "@type": "Offer", name: "Basic", price: "0", priceCurrency: "USD" },
            { "@type": "Offer", name: "Plus", price: "9.99", priceCurrency: "USD" },
            { "@type": "Offer", name: "Pro", price: "19.99", priceCurrency: "USD" },
          ],
        },
        faqPage(`${SITE_URL}/#faq`, faqs),
      ]}
    />
  );
}

/** A page under the landing page: what it is, where it sits, and its questions. */
export function PageStructuredData({
  path,
  name,
  title,
  description,
  faqs,
  article,
}: {
  path: string;
  /** Short name, for the breadcrumb. */
  name: string;
  title: string;
  description: string;
  faqs: ReadonlyArray<Faq>;
  /** For a written guide: its headline and when it was first published (YYYY-MM-DD). */
  article?: { headline: string; published: string };
}) {
  const url = `${SITE_URL}${path}`;
  const articleNode = article
    ? [
        {
          "@type": "Article",
          "@id": `${url}#article`,
          headline: article.headline,
          description,
          datePublished: article.published,
          inLanguage: "en",
          mainEntityOfPage: { "@id": `${url}#page` },
          author: ORGANIZATION,
          publisher: ORGANIZATION,
          image: `${SITE_URL}/brand/dekki-banner.png`,
        },
      ]
    : [];
  return (
    <JsonLd
      graph={[
        {
          "@type": "WebPage",
          "@id": `${url}#page`,
          url,
          name: title,
          description,
          isPartOf: WEBSITE,
          about: { "@id": `${SITE_URL}/#app` },
          inLanguage: "en",
        },
        {
          "@type": "BreadcrumbList",
          "@id": `${url}#breadcrumb`,
          itemListElement: [
            { "@type": "ListItem", position: 1, name: "Dekki", item: SITE_URL },
            { "@type": "ListItem", position: 2, name, item: url },
          ],
        },
        ...articleNode,
        faqPage(`${url}#faq`, faqs),
      ]}
    />
  );
}
