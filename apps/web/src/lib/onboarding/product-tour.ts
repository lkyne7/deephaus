/**
 * The guided tour of the app that runs the first time someone reaches Home
 * after setup. Its outcome is saved on the account under
 * user_metadata.product_tour, so it runs once per account, not per browser.
 */

import { currentSetupAnswers } from "@/lib/onboarding/metadata";

export type ProductTourOutcome = "completed" | "skipped";

export type ProductTourStep = {
  id: string;
  /** Value of the data-tour attribute to point at; none for a centred step. */
  target?: string;
  title: string;
  body: string;
};

type UserWithMetadata = {
  user_metadata?: Record<string, unknown> | null;
};

/** Where the replay link sends people; the tour starts and drops the query. */
export const PRODUCT_TOUR_REPLAY_HREF = "/dashboard?tour=1";

/** The tour starts on its own only here. */
export const PRODUCT_TOUR_HOME_PATH = "/dashboard";

/**
 * Whether to run the tour on its own: the account went through the current
 * setup (on web or phone), which saves the daily minutes, and has not seen
 * the tour. Accounts from before this setup never get it unasked.
 */
export function shouldOfferProductTour(user: UserWithMetadata | null | undefined): boolean {
  const metadata = user?.user_metadata;
  if (!metadata) return false;
  if (metadata.product_tour && typeof metadata.product_tour === "object") return false;
  return currentSetupAnswers(user) !== null;
}

/** This browser's note that the tour ran, so a slow save cannot repeat it. */
export function productTourStorageKey(userId: string): string {
  return `dekki:product-tour:v1:${userId}`;
}

/**
 * The steps in order. With no cards yet there is no day to show, so the tour
 * ends on the box that makes the first ones instead of starting there.
 */
export function productTourSteps(searchShortcut: string, { hasCards }: { hasCards: boolean }): ProductTourStep[] {
  const home: ProductTourStep[] = hasCards
    ? [
        {
          id: "today",
          target: "home-today",
          title: "Your day starts here",
          body: "Home shows how many cards are ready today. Start review studies them, oldest first.",
        },
        {
          id: "composer",
          target: "home-composer",
          title: "Make more cards",
          body: "Name a topic, paste notes, or add a PDF, slides or a link here, and Dekki writes the cards.",
        },
      ]
    : [];
  const firstCards: ProductTourStep[] = hasCards
    ? []
    : [
        {
          id: "first-cards",
          target: "home-composer",
          title: "Now make your first cards",
          body: "Name a topic, paste notes, or add a PDF, slides or a link, and Dekki writes the cards. After that, Home shows what's ready to study each day.",
        },
      ];
  return [
    {
      id: "welcome",
      title: "Welcome to Dekki",
      body: "Here's a one-minute look around, so you know where everything is.",
    },
    ...home,
    {
      id: "create",
      target: "nav-create",
      title: "Create",
      body: "The full workspace for making cards: your sources, the cards being written, and a chat to change them.",
    },
    {
      id: "decks",
      target: "nav-decks",
      title: "Decks",
      body: "Every deck you've made or saved. Open one to study it, edit its cards, or change how many new cards it adds a day.",
    },
    {
      id: "exams",
      target: "nav-exams",
      title: "Exams",
      body: "Have a test coming up? Pick the decks and the date, and Dekki plans your reviews so you're ready on the day.",
    },
    {
      id: "community",
      target: "nav-community",
      title: "Community",
      body: "Decks shared by other learners. Save one and study it like your own.",
    },
    {
      id: "insights",
      target: "nav-insights",
      title: "Insights",
      body: "Your streak, how much you're remembering, and the reviews coming up.",
    },
    {
      id: "account",
      target: "account",
      title: "Settings and help",
      body: `Study settings, reminders and your plan are in this menu, along with this tour if you want it again. Press ${searchShortcut} to find any card.`,
    },
    ...firstCards,
  ];
}

export type Rect = { top: number; left: number; width: number; height: number };
export type Size = { width: number; height: number };
export type PopoverSide = "right" | "bottom" | "top" | "left" | "center";

/**
 * Where the step's box goes: beside the highlighted element on the first
 * side it fits (right, below, above, left), kept inside the window.
 */
export function placePopover(
  target: Rect | null,
  popover: Size,
  viewport: Size,
  gap = 14,
  margin = 12,
): { top: number; left: number; side: PopoverSide } {
  const clamp = (value: number, size: number, max: number) =>
    Math.max(margin, Math.min(value, max - size - margin));

  if (!target) {
    return {
      top: clamp((viewport.height - popover.height) / 2, popover.height, viewport.height),
      left: clamp((viewport.width - popover.width) / 2, popover.width, viewport.width),
      side: "center",
    };
  }

  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const middleY = target.top + target.height / 2 - popover.height / 2;
  const middleX = target.left + target.width / 2 - popover.width / 2;

  const candidates: Array<{ side: PopoverSide; top: number; left: number; fits: boolean }> = [
    { side: "right", top: middleY, left: right + gap, fits: right + gap + popover.width <= viewport.width - margin },
    { side: "bottom", top: bottom + gap, left: middleX, fits: bottom + gap + popover.height <= viewport.height - margin },
    { side: "top", top: target.top - gap - popover.height, left: middleX, fits: target.top - gap - popover.height >= margin },
    { side: "left", top: middleY, left: target.left - gap - popover.width, fits: target.left - gap - popover.width >= margin },
  ];
  const chosen = candidates.find((candidate) => candidate.fits) ?? candidates[1];
  return {
    top: clamp(chosen.top, popover.height, viewport.height),
    left: clamp(chosen.left, popover.width, viewport.width),
    side: chosen.side,
  };
}
