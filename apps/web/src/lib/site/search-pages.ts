/**
 * Landing pages written for one search each ("anki alternative", "pdf to
 * flashcards"...). Each has its own route under app/(marketing) and is drawn
 * by components/landing/search-landing-page.tsx. Every claim here is about
 * what Dekki does; check it against the app before changing it.
 */

type Item = { icon: string; title: string; body: string };

export type SearchPage = {
  slug: string;
  /** Short name, for the footer and the breadcrumb. */
  label: string;
  /** The search result's title and description. */
  title: string;
  description: string;
  heading: string;
  lead: string;
  /** The picture beside or under the heading: the study cards or the Create page. */
  visual: "deck" | "create";
  points: Item[];
  stepsTitle: string;
  steps: Item[];
  faqs: { q: string; a: string }[];
  closing: string;
};

const FREE_ANSWER =
  "The Basic plan is free and includes manual flashcards, spaced repetition study, and Anki import and export. AI card writing has a monthly limit on Basic; Plus and Pro raise it.";

const ANKI_EXPORT_ANSWER = "Yes. Any deck exports as a .apkg file that opens in Anki desktop and AnkiMobile.";

export const SEARCH_PAGES = {
  "anki-alternative": {
    slug: "anki-alternative",
    label: "Anki alternative",
    title: "Anki Alternative with AI Flashcards and FSRS | Dekki",
    description:
      "Dekki is an Anki alternative that writes flashcards from your notes and PDFs with AI. Import your .apkg decks, study with FSRS-7, and export back any time.",
    heading: "An Anki alternative that writes the cards for you",
    lead: "Dekki keeps what makes Anki work, spaced repetition and the decks you already have, and adds AI that writes flashcards from your notes.",
    visual: "deck",
    points: [
      {
        icon: "ri-inbox-archive-line",
        title: "Your decks come with you",
        body: "Import a .apkg or .colpkg file with its images and cloze cards. Choose Keep scheduling and your review history comes too.",
      },
      {
        icon: "ri-brain-line",
        title: "FSRS, already set up",
        body: "Dekki schedules with FSRS-7, a state-of-the-art open-source scheduling algorithm. It is on from your first card, with nothing to tune.",
      },
      {
        icon: "ri-sparkling-2-line",
        title: "Cards written from your material",
        body: "Add a PDF, slides or a lecture transcript and ask for cards. You get one idea per card, as question and answer, cloze or image occlusion.",
      },
      {
        icon: "ri-download-2-line",
        title: "Never locked in",
        body: "Export any deck as a real .apkg file and carry on in Anki whenever you like.",
      },
    ],
    stepsTitle: "Moving from Anki",
    steps: [
      { icon: "ri-upload-2-line", title: "Export from Anki", body: "File, then Export, as a deck package." },
      { icon: "ri-inbox-archive-line", title: "Import into Dekki", body: "Drop the file in. Large decks are fine." },
      { icon: "ri-play-line", title: "Keep studying", body: "In your browser or the desktop app, in sync." },
    ],
    faqs: [
      { q: "Is Dekki free like Anki?", a: FREE_ANSWER },
      {
        q: "Can I import my Anki decks with their review history?",
        a: "Yes. Import a .apkg or .colpkg file and choose Keep scheduling to bring each card's history with it. Without it, the cards arrive as new.",
      },
      { q: "Can I go back to Anki later?", a: ANKI_EXPORT_ANSWER },
      {
        q: "Does Dekki use FSRS?",
        a: "Yes. Every review is scheduled with FSRS-7. You rate each card Again, Hard, Good or Easy, as in Anki.",
      },
    ],
    closing: "Bring a deck and see how it feels.",
  },

  "quizlet-alternative": {
    slug: "quizlet-alternative",
    label: "Quizlet alternative",
    title: "Quizlet Alternative with Spaced Repetition | Dekki",
    description:
      "Dekki is a Quizlet alternative built on spaced repetition. Import your Quizlet sets and review each flashcard just before you would forget it. Free to start.",
    heading: "A Quizlet alternative built on spaced repetition",
    lead: "Bring your Quizlet sets into Dekki and each card comes back just before you would forget it.",
    visual: "deck",
    points: [
      {
        icon: "ri-inbox-archive-line",
        title: "Your sets come with you",
        body: "Export a set from Quizlet and paste it in, or drop the file. Terms and definitions become flashcards.",
      },
      {
        icon: "ri-timer-line",
        title: "Reviews timed to your memory",
        body: "Rate each card and FSRS-7 decides when you see it next: days away for what you know, minutes for what you missed.",
      },
      {
        icon: "ri-sparkling-2-line",
        title: "Cards written from your notes",
        body: "Add a PDF, slides or a lecture and ask for flashcards, instead of typing every term.",
      },
      {
        icon: "ri-calendar-event-line",
        title: "A plan for exam day",
        body: "Add the exam date and what it covers. Dekki plans each day until then.",
      },
    ],
    stepsTitle: "Moving from Quizlet",
    steps: [
      { icon: "ri-upload-2-line", title: "Export your set", body: "In Quizlet, with a tab between term and definition." },
      { icon: "ri-clipboard-line", title: "Paste it into Dekki", body: "Or drop the exported file." },
      { icon: "ri-play-line", title: "Start reviewing", body: "Every card is scheduled from your first answer." },
    ],
    faqs: [
      {
        q: "Can I import my Quizlet sets into Dekki?",
        a: "Yes. Export the set from Quizlet with a tab between each term and definition, then paste the text into Dekki or use the exported file.",
      },
      { q: "Is Dekki free?", a: FREE_ANSWER },
      {
        q: "How is spaced repetition different from flipping through a set?",
        a: "Flipping through a set shows every card equally often. Spaced repetition shows each card when you are about to forget it, so easy cards take less of your time and hard ones get more.",
      },
      {
        q: "Can I get my flashcards out again?",
        a: "Yes. Decks export as Anki .apkg files, or as text you can import back into Quizlet.",
      },
    ],
    closing: "Bring a set and see the difference.",
  },

  "pdf-to-flashcards": {
    slug: "pdf-to-flashcards",
    label: "PDF to flashcards",
    title: "PDF to Flashcards: Make Cards from Any PDF with AI | Dekki",
    description:
      "Turn a PDF into flashcards with AI. Add slides, a paper or a whole textbook, ask for cards, then study with spaced repetition or export to Anki.",
    heading: "Turn any PDF into flashcards",
    lead: "Add a PDF and ask for cards in plain words. They appear beside the chat as they are written.",
    visual: "create",
    points: [
      {
        icon: "ri-book-open-line",
        title: "Whole textbooks, not just handouts",
        body: "Dekki reads long PDFs section by section, so a textbook works as well as a set of slides.",
      },
      {
        icon: "ri-file-copy-line",
        title: "One idea per card",
        body: "Question and answer or fill-in-the-blank, with formulas written in LaTeX.",
      },
      {
        icon: "ri-image-line",
        title: "Diagrams become cards too",
        body: "Dekki finds the figures in your PDF. On Plus, it can hide their labels for you to recall.",
      },
      {
        icon: "ri-cursor-line",
        title: "Or pick a passage",
        body: "Open the PDF in Dekki, select what matters, and ask for cards on just that.",
      },
    ],
    stepsTitle: "How it works",
    steps: [
      { icon: "ri-file-pdf-2-line", title: "Add the PDF", body: "Slides, a paper or a textbook." },
      { icon: "ri-sparkling-2-line", title: "Ask for cards", body: "Say how many, or which chapters." },
      { icon: "ri-calendar-check-line", title: "Edit, then study", body: "Reviews are scheduled for you." },
    ],
    faqs: [
      {
        q: "How do I turn a PDF into flashcards?",
        a: "Add the PDF on Dekki's Create page and ask for cards. The AI reads it and writes one idea per card, and you can edit any of them before you study.",
      },
      {
        q: "Does it work with long textbooks?",
        a: "Yes. Long PDFs are read section by section, and you can ask for cards from particular chapters.",
      },
      { q: "Can I export the flashcards to Anki?", a: ANKI_EXPORT_ANSWER },
      {
        q: "Is it free?",
        a: "You can make flashcards from PDFs on the free Basic plan, up to its monthly AI limit. Plus and Pro raise the limit.",
      },
    ],
    closing: "Your first deck is one PDF away.",
  },

  "ai-flashcard-maker": {
    slug: "ai-flashcard-maker",
    label: "AI flashcard maker",
    title: "AI Flashcard Maker: Notes to Flashcards in Minutes | Dekki",
    description:
      "Dekki's AI flashcard maker turns notes, PDFs, slides and lectures into flashcards, then schedules them with FSRS spaced repetition. Free to start.",
    heading: "An AI flashcard maker that also schedules your reviews",
    lead: "Give Dekki your notes, a PDF, slides or just a topic. It writes the flashcards, then brings each one back when you are about to forget it.",
    visual: "create",
    points: [
      {
        icon: "ri-stack-line",
        title: "From anything you study",
        body: "Notes, PDFs, slides, YouTube transcripts, Notion pages, or a topic with no source at all.",
      },
      {
        icon: "ri-chat-3-line",
        title: "You steer it in a chat",
        body: "Ask for more cards, a different style or a fix, in plain words. Every card stays editable.",
      },
      {
        icon: "ri-shapes-line",
        title: "Cards worth keeping",
        body: "One idea per card, as question and answer, fill-in-the-blank or image occlusion.",
      },
      {
        icon: "ri-brain-line",
        title: "Then it schedules them",
        body: "FSRS-7 spaced repetition decides when each card returns, so you study only what is due.",
      },
    ],
    stepsTitle: "How it works",
    steps: [
      { icon: "ri-clipboard-line", title: "Add your material", body: "Notes, a PDF, a transcript or just a topic." },
      { icon: "ri-sparkling-2-line", title: "Ask for cards", body: "One idea per card, yours to edit." },
      { icon: "ri-calendar-check-line", title: "Review a little each day", body: "Only what's due, usually a few minutes." },
    ],
    faqs: [
      {
        q: "What is an AI flashcard maker?",
        a: "A tool that reads your study material and writes flashcards from it. Dekki also schedules those flashcards with spaced repetition, so making them and remembering them happen in one place.",
      },
      { q: "Is Dekki's AI flashcard maker free?", a: FREE_ANSWER },
      {
        q: "What can it make flashcards from?",
        a: "Notes, PDFs, slides, YouTube transcripts, Notion pages, or just a topic. Anki decks and Quizlet sets import as they are.",
      },
      { q: "Can I use the flashcards in Anki?", a: ANKI_EXPORT_ANSWER },
    ],
    closing: "Hand over your notes. Get back a deck.",
  },
} as const satisfies Record<string, SearchPage>;

export type SearchPageSlug = keyof typeof SEARCH_PAGES;

/** In the order the footer lists them. */
export const SEARCH_PAGE_LIST: readonly SearchPage[] = Object.values(SEARCH_PAGES);
