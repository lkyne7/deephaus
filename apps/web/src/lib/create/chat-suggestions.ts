/** Suggested prompts shown as chips above the Create chat composer. */
export const CREATE_CHAT_SUGGESTIONS: ReadonlyArray<{ label: string; prompt: string }> = [
  {
    label: "Make answers more concise",
    prompt: "Make the answers more concise without losing any key facts.",
  },
  {
    label: "Fix typos and grammar",
    prompt: "Fix any spelling, grammar, or punctuation mistakes. Keep the wording otherwise unchanged.",
  },
  {
    label: "Make questions more specific",
    prompt:
      "Rewrite vague questions so they have exactly one unambiguous answer, keeping the same answer.",
  },
  {
    label: "Add exam-topic tags",
    prompt: "Add 1–3 concise topic tags to each card suitable for exam revision. Keep existing tags.",
  },
];