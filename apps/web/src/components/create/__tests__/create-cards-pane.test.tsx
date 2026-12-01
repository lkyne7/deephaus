// @vitest-environment jsdom
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: ReactNode; href: string }) => <a {...props}>{children}</a>,
}));

import { CreateCardsPane, type CreateListCard } from "@/components/create/create-cards-pane";

const card: CreateListCard = {
  id: "card-1",
  job_id: "job-1",
  type: "basic",
  front: "What does a competitive inhibitor do to $V_{max}$?",
  back: "Nothing: the slope $\\frac{K_m}{V_{max}}$ rises but $V_{max}$ stays the same.",
  cloze_text: null,
  extra: null,
  occlusion_data: null,
  tags: [],
  sort_order: 0,
  user_edited: false,
  source_ref: null,
  source_quote: null,
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "",
};

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("renders math in a row's answer line as it does in its question", async () => {
  const noop = () => undefined;
  await act(async () => {
    root.render(
      <CreateCardsPane
        cards={[card]}
        totalCards={1}
        projectId="deck-1"
        cardsLoading={false}
        cardsRefreshing={false}
        loadingMoreCards={false}
        hasMoreCards={false}
        busy={false}
        focusedId={null}
        overlayOpen={false}
        flashIds={new Set()}
        pulseIds={new Set()}
        actionBusy={new Map()}
        rewriteNotice={null}
        selectedIds={new Set()}
        filter="all"
        onFilterChange={noop}
        newCount={0}
        unseenIds={new Set()}
        search=""
        onSearchChange={noop}
        sourceFilter={null}
        onClearSourceFilter={noop}
        sourceHeadings={new Map()}
        listScrollRef={createRef<HTMLDivElement>()}
        loadMoreRef={createRef<HTMLDivElement>()}
        cardRowRefs={{ current: new Map() }}
        onSelectionChange={noop}
        onOpenCard={noop}
        onCreateCard={noop}
        onDeleteCard={noop}
        onDeleteSelected={noop}
        onAssistCard={noop}
        onGenerateMnemonic={noop}
        onRegenerateCard={noop}
        onUndoRewrite={noop}
        onDismissRewriteNotice={noop}
        onOpenAssistant={noop}
      />,
    );
  });

  const question = host.querySelector(".dh-cards-row__question")!;
  const answer = host.querySelector(".dh-cards-row__answer")!;
  // The question already rendered its formula; the answer has to match it.
  expect(question.querySelector(".katex")).not.toBeNull();
  expect(answer.querySelectorAll(".katex").length).toBe(2);
  // No formula is left as its source text outside the rendered math.
  const outsideMath = [...answer.querySelectorAll("*")]
    .filter((el) => !el.closest(".katex") && el.children.length === 0)
    .map((el) => el.textContent)
    .join(" ");
  expect(outsideMath).not.toContain("$");
  expect(answer.textContent).toContain("stays the same");
});
