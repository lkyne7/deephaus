// @vitest-environment jsdom
import { act, createRef, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("next/link", () => ({
  default: ({ children, ...props }: { children: ReactNode; href: string }) => <a {...props}>{children}</a>,
}));

import { CreateCardsPane, type CreateCardsPaneProps, type CreateListCard } from "@/components/create/create-cards-pane";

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

const noop = () => undefined;

/** The pane with every prop at rest; `props` overrides any of them. */
function renderPane(props: Partial<CreateCardsPaneProps> = {}) {
  return root.render(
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
      sort="newest"
      onSortChange={noop}
      sourceOptions={[]}
      onSourceFilterChange={noop}
      tag=""
      onTagChange={noop}
      cardState=""
      onCardStateChange={noop}
      onClearFilters={noop}
      onSelectAll={noop}
      matchingCount={1}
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
      {...props}
    />,
  );
}

it("renders math in a row's answer line as it does in its question", async () => {
  await act(async () => {
    renderPane();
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

it("always shows the sort and filter row, with no source headings in the list", async () => {
  await act(async () => {
    renderPane({ cards: [{ ...card, source_id: "source-1" }], sort: "alpha" });
  });
  // The Source filter replaced the headings that grouped rows by source.
  expect(host.querySelector(".dhc-group")).toBeNull();
  const row = host.querySelector('[aria-label="Sort and filter cards"]');
  expect(row?.querySelector('[aria-label="Sort cards"]')?.textContent).toContain("A–Z");
  // The sort alone changes order, not which cards show: no Clear filters.
  expect(row?.textContent).not.toContain("Clear filters");
});

it("offers Clear filters once a filter narrows the list", async () => {
  const onClearFilters = vi.fn();
  await act(async () => {
    renderPane({ cardState: "suspended", onClearFilters });
  });
  const clear = [...host.querySelectorAll("button")].find((b) => b.textContent === "Clear filters");
  expect(clear).toBeDefined();
  await act(async () => clear!.click());
  expect(onClearFilters).toHaveBeenCalledOnce();
});

it("shows the Cards page's selection bar with Create's actions", async () => {
  const onOpenAssistant = vi.fn();
  const onDeleteSelected = vi.fn();
  const onSelectAll = vi.fn();
  const second = { ...card, id: "card-2" };
  await act(async () => {
    // Two cards loaded of the 240 the list matches: Select all offers every one.
    renderPane({
      cards: [card, second],
      matchingCount: 240,
      selectedIds: new Set(["card-1"]),
      onOpenAssistant,
      onDeleteSelected,
      onSelectAll,
    });
  });
  const bar = host.querySelector('[role="toolbar"][aria-label="Selected cards"]')!;
  expect(bar.textContent).toContain("1 selected");
  const buttons = [...bar.querySelectorAll("button")];
  const named = (text: string) => buttons.find((b) => b.textContent?.trim() === text)!;
  // Only what the Create page does with cards: no move, tag or suspend.
  expect(buttons.map((b) => b.textContent?.trim() || b.getAttribute("aria-label"))).toEqual([
    "Select all 240",
    "Edit with AI",
    "Delete",
    "Clear selection",
  ]);
  await act(async () => named("Select all 240").click());
  expect(onSelectAll).toHaveBeenCalledOnce();
  await act(async () => named("Edit with AI").click());
  await act(async () => named("Delete").click());
  expect(onOpenAssistant).toHaveBeenCalledOnce();
  expect(onDeleteSelected).toHaveBeenCalledOnce();
});

it("drops Select all once every matching card is ticked, loaded or not", async () => {
  await act(async () => {
    renderPane({ cards: [card], matchingCount: 3, selectedIds: new Set(["card-1", "x-2", "x-3"]) });
  });
  const bar = host.querySelector('[aria-label="Selected cards"]')!;
  expect(bar.textContent).toContain("3 selected");
  expect(bar.textContent).not.toContain("Select all");
});
