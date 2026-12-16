/**
 * The plans as the pricing page describes them. What each plan can do comes
 * from lib/billing/plans.ts; keep the two in step.
 */

export type MarketingPlan = {
  key: "basic" | "plus" | "pro";
  name: string;
  /** One line under the name. */
  summary: string;
  price: string;
  cadence: string;
  /** Under the price: the yearly price, or why there is none. */
  yearly: string;
  features: readonly string[];
  featured: boolean;
};

export const PLANS: readonly MarketingPlan[] = [
  {
    key: "basic",
    name: "Basic",
    summary: "Everything you need to make cards and study them, free for good.",
    price: "US$0",
    cadence: "forever",
    yearly: "No credit card required",
    features: [
      "Unlimited flashcards you make yourself",
      "Spaced repetition with FSRS-7",
      "AI card writing up to a monthly limit",
      "Anki import and export",
      "Video transcription",
    ],
    featured: false,
  },
  {
    key: "plus",
    name: "Plus",
    summary: "20× the AI usage of Basic, for regular classes and study projects.",
    price: "US$9.99",
    cadence: "per month",
    yearly: "or US$99.99 billed yearly",
    features: [
      "Everything in Basic",
      "20× the AI usage of Basic",
      "Cloud sources and automatic occlusion",
      "Advanced analytics",
      "Larger uploads",
    ],
    featured: true,
  },
  {
    key: "pro",
    name: "Pro",
    summary: "Our highest AI usage limit, for intensive study.",
    price: "US$19.99",
    cadence: "per month",
    yearly: "or US$199.99 billed yearly",
    features: [
      "Everything in Plus",
      "50× the AI usage of Basic",
      "Connect ChatGPT, Claude or Cursor",
      "Priority processing",
    ],
    featured: false,
  },
];
