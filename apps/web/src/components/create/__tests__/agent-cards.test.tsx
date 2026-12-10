// @vitest-environment jsdom
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentPickItem, AgentPickList, AgentProposal, AgentReview } from "@deephaus/shared";
import { PickListCard, QuestionCard, ReviewCard, TaskList, plainCardText } from "@/components/create/agent-cards";

let root: Root;
let host: HTMLDivElement;

async function render(element: ReactElement) {
  await act(async () => root.render(element));
}

async function click(target: Element | null | undefined) {
  if (!target) throw new Error("Nothing to click");
  await act(async () => (target as HTMLElement).click());
}

function buttons(): HTMLButtonElement[] {
  return [...host.querySelectorAll("button")];
}

function button(text: string): HTMLButtonElement | undefined {
  return buttons().find((element) => element.textContent?.trim() === text);
}

function checkboxes(): HTMLInputElement[] {
  return [...host.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe("plainCardText", () => {
  it("strips tags, shows clozes as their answers and collapses whitespace", () => {
    expect(plainCardText(null)).toBe("");
    expect(plainCardText("<p>The <b>mito</b>chondria</p><p>makes&nbsp;ATP</p>")).toBe("The mitochondria makes ATP");
    expect(plainCardText("{{c1::Paris::city}} is the capital of {{c2::France}}")).toBe(
      "[Paris] is the capital of [France]",
    );
    expect(plainCardText("  one\n\n two<br>three ")).toBe("one two three");
    expect(plainCardText("a &lt; b &amp;&amp; c &gt; d")).toBe("a < b && c > d");
    expect(plainCardText("2\\*3 costs \\$5, {{c1::std:&#58;vector}}")).toBe("2*3 costs $5, [std::vector]");
    expect(plainCardText("{{c1::$\\frac{dy}{dx^{2}}$::ratio}}")).toBe("[$\\frac{dy}{dx^{2}}$]");
  });
});

describe("QuestionCard", () => {
  const options = [{ label: "Definitions", detail: "One term per card" }, { label: "Applications" }, { label: "Both" }];

  it("answers with the tapped option", async () => {
    const onAnswer = vi.fn();
    await render(<QuestionCard question={{ question: "What kind of cards?", options }} onAnswer={onAnswer} />);
    expect(host.querySelector('[role="group"]')?.getAttribute("aria-label")).toBe("What kind of cards?");
    expect(host.textContent).toContain("One term per card");
    expect(host.textContent).toContain("Or type your own answer below.");
    expect(button("Send")).toBeUndefined();
    await click(buttons().find((element) => element.textContent?.includes("Applications")));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("Applications");
  });

  it("sends several ticked options together, in the order shown", async () => {
    const onAnswer = vi.fn();
    await render(<QuestionCard question={{ question: "Which?", options, multi: true }} onAnswer={onAnswer} />);
    expect(button("Send")?.disabled).toBe(true);
    await click(checkboxes()[2]);
    await click(checkboxes()[0]);
    expect(button("Send")?.disabled).toBe(false);
    await click(button("Send"));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith("Definitions, Both");
  });

  it("disables every control when disabled", async () => {
    await render(<QuestionCard question={{ question: "Which?", options }} disabled onAnswer={() => {}} />);
    expect(buttons().every((element) => element.disabled)).toBe(true);
    await render(<QuestionCard question={{ question: "Which?", options, multi: true }} disabled onAnswer={() => {}} />);
    expect(checkboxes().every((element) => element.disabled)).toBe(true);
  });
});

describe("PickListCard", () => {
  const glossary: AgentPickList = {
    kind: "glossary",
    title: "Terms in Chapter 3",
    sourceId: "source-1",
    note: "Defined in bold in the text.",
    items: [
      { label: "Osmosis", detail: "Water moving across a membrane" },
      { label: "Diffusion", count: 3 },
      { label: "Active transport", count: 1 },
    ],
    action: "Make cards",
  };
  const syllabus: AgentPickList = {
    kind: "exam_topics",
    title: "Syllabus check",
    sourceId: null,
    items: [
      { label: "Cell membrane", status: "covered", cards: [3, 7, 12, 14, 15, 16, 20, 21], count: 4 },
      { label: "Osmosis", status: "partial", cards: [9] },
      { label: "Active transport", status: "missing", cards: [1] },
      { label: "Endocytosis", status: "missing" },
    ],
    action: "Fill the gaps",
  };

  it("ticks everything when no item has a status", async () => {
    await render(<PickListCard list={glossary} onUse={() => {}} />);
    expect(checkboxes().map((box) => box.checked)).toEqual([true, true, true]);
    expect(host.textContent).toContain("3 of 3 picked");
    expect(host.textContent).toContain("Defined in bold in the text.");
    expect(host.querySelector(".dhc-picklist__summary")).toBeNull();
    // A bare count, and only when it is more than one.
    expect([...host.querySelectorAll(".dhc-picklist__count")].map((element) => element.textContent)).toEqual(["3"]);
    expect(host.querySelector(".dhc-picklist__head > i")?.className).toBe("ri-book-2-line");
  });

  it("ticks only the gaps when the list was checked against the deck", async () => {
    await render(<PickListCard list={syllabus} onUse={() => {}} />);
    expect(checkboxes().map((box) => box.checked)).toEqual([false, true, true, true]);
    expect(host.querySelector(".dhc-picklist__summary")?.textContent).toBe("1 covered · 1 partly · 2 not covered");
    expect(host.textContent).toContain("3 of 4 picked");
    expect([...host.querySelectorAll(".dhc-picklist__status")].map((mark) => mark.getAttribute("aria-label"))).toEqual([
      "Covered",
      "Partly covered",
      "Not covered",
      "Not covered",
    ]);
    // Covering cards show for covered and partial items only: six numbers, then the rest as a count.
    expect([...host.querySelectorAll(".dhc-picklist__detail")].map((element) => element.textContent)).toEqual([
      "cards 3, 7, 12, 14, 15, 16 +2",
      "card 9",
    ]);
    expect(host.querySelector(".dhc-picklist__count")?.textContent).toBe("×4");
  });

  it("sends the picked items in list order", async () => {
    const onUse = vi.fn<(items: AgentPickItem[]) => void>();
    await render(<PickListCard list={syllabus} onUse={onUse} />);
    await click(checkboxes()[0]);
    await click(checkboxes()[2]);
    await click(button("Fill the gaps"));
    expect(onUse).toHaveBeenCalledExactlyOnceWith([syllabus.items[0], syllabus.items[1], syllabus.items[3]]);
  });

  it("clears and selects all, and will not send an empty pick", async () => {
    await render(<PickListCard list={glossary} onUse={() => {}} />);
    await click(button("Clear"));
    expect(checkboxes().some((box) => box.checked)).toBe(false);
    expect(host.textContent).toContain("Pick what to make cards for.");
    expect(button("Make cards")?.disabled).toBe(true);
    await click(button("Select all"));
    expect(checkboxes().every((box) => box.checked)).toBe(true);
    expect(button("Make cards")?.disabled).toBe(false);
  });

  it("locks once used", async () => {
    await render(<PickListCard list={glossary} used onUse={() => {}} />);
    expect(checkboxes().every((box) => box.disabled)).toBe(true);
    expect(button("Make cards")?.disabled).toBe(true);
    expect(button("Clear")).toBeUndefined();
    expect(host.querySelector(".dhc-picklist__foot > span")?.textContent).toBe("Sent");
  });
});

describe("ReviewCard", () => {
  const basic = { type: "basic" as const, front: "<p>Capital of France?</p>", back: "Paris, on the Seine", cloze_text: null, extra: null };
  function proposal(id: string, change: AgentProposal["change"], extra: Partial<AgentProposal> = {}): AgentProposal {
    return { id, cardIds: [`card-${id}`], target: `Card ${id}`, title: `Change ${id}`, before: basic, change, ...extra };
  }
  const review: AgentReview = {
    title: "Card check",
    proposals: [
      proposal(
        "1",
        { kind: "edit", after: { front: "Capital of France?", back: "Paris", cloze_text: null, extra: null } },
        { reason: "The answer says more than it needs to.", labels: ["Too long"], evidence: "Paris is the capital." },
      ),
      proposal("2", {
        kind: "replace",
        cards: [
          { type: "basic", front: "Capital of France?", back: "Paris", cloze_text: null, extra: null, tags: [] },
          { type: "cloze", front: null, back: null, cloze_text: "Paris is on the {{c1::Seine}}", extra: "A river", tags: [] },
        ],
      }),
      proposal("3", { kind: "delete" }),
      proposal("4", { kind: "suspend" }),
    ],
  };

  function rows(): HTMLLIElement[] {
    return [...host.querySelectorAll<HTMLLIElement>(".dhc-review__item")];
  }

  it("shows each kind of change", async () => {
    await render(<ReviewCard review={review} state={{}} onAccept={() => {}} onSkip={() => {}} />);
    const [edit, replace, remove, suspend] = rows();
    // Only the answer changed, so there is one diff and no field label.
    expect(edit!.querySelectorAll(".dhc-review__diff")).toHaveLength(1);
    expect(edit!.querySelector(".dhc-review__field")).toBeNull();
    expect(edit!.querySelector("del")?.textContent).toBe("Paris, on the Seine");
    expect(edit!.querySelector("ins")?.textContent).toBe("Paris");
    expect(edit!.querySelector(".dhc-review__label")?.textContent).toBe("Too long");
    expect(edit!.querySelector(".dhc-review__reason")?.textContent).toBe("The answer says more than it needs to.");
    expect(edit!.querySelector(".dhc-review__evidence")?.textContent).toBe("From your source: “Paris is the capital.”");

    expect(replace!.querySelector("del")?.textContent).toBe("Capital of France?");
    expect(replace!.textContent).toContain("Becomes 2 cards:");
    expect([...replace!.querySelectorAll(".dhc-review__cards li")].map((card) => card.textContent)).toEqual([
      "Capital of France?Paris",
      "Paris is on the [Seine]A river",
    ]);

    expect(remove!.querySelector(".dhc-review__tag")?.textContent).toBe("Delete");
    expect(remove!.querySelector(".dhc-review__text")?.textContent).toBe("Capital of France?");
    expect(suspend!.querySelector(".dhc-review__tag")?.textContent).toBe("Suspend");
  });

  it("labels the fields when an edit changes more than one, and shows new text alone with no before", async () => {
    const both = proposal("1", { kind: "edit", after: { front: "Capital city of France?", back: "Paris", cloze_text: null, extra: null } });
    const fresh = proposal(
      "2",
      { kind: "edit", after: { front: null, back: "Paris", cloze_text: null, extra: null } },
      { before: undefined },
    );
    await render(
      <ReviewCard review={{ title: "Edits", proposals: [both, fresh] }} state={{}} onAccept={() => {}} onSkip={() => {}} />,
    );
    const [first, second] = rows();
    expect([...first!.querySelectorAll(".dhc-review__field")].map((label) => label.textContent)).toEqual([
      "Question",
      "Answer",
    ]);
    expect(second!.querySelector("del")).toBeNull();
    expect(second!.querySelector("ins")?.textContent).toBe("Paris");
  });

  it("accepts and skips one proposal at a time", async () => {
    const onAccept = vi.fn();
    const onSkip = vi.fn();
    await render(<ReviewCard review={review} state={{}} onAccept={onAccept} onSkip={onSkip} />);
    await click([...rows()[1]!.querySelectorAll("button")].find((element) => element.textContent === "Accept"));
    await click([...rows()[2]!.querySelectorAll("button")].find((element) => element.textContent === "Skip"));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith(["2"]);
    expect(onSkip).toHaveBeenCalledExactlyOnceWith(["3"]);
  });

  it("accepts all sends only the proposals still open", async () => {
    const onAccept = vi.fn();
    await render(
      <ReviewCard
        review={review}
        state={{ "1": "accepted", "3": "failed" }}
        applying={new Set(["4"])}
        onAccept={onAccept}
        onSkip={() => {}}
      />,
    );
    await click(button("Accept all (1)"));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith(["2"]);
  });

  it("collapses decided rows, with a retry on the ones that failed", async () => {
    const onAccept = vi.fn();
    await render(
      <ReviewCard
        review={review}
        state={{ "1": "accepted", "2": "skipped", "3": "failed" }}
        applying={new Set(["4"])}
        onAccept={onAccept}
        onSkip={() => {}}
      />,
    );
    const [accepted, skipped, failed, applying] = rows();
    expect(accepted!.textContent).toBe("Card 1 · Change 1Accepted");
    expect(accepted!.querySelector("button")).toBeNull();
    expect(accepted!.querySelector(".dhc-review__change")).toBeNull();
    expect(skipped!.textContent).toBe("Card 2 · Change 2Skipped");
    expect(skipped!.querySelector("button")).toBeNull();
    expect(failed!.textContent).toContain("Couldn't apply");
    expect([...failed!.querySelectorAll("button")].map((element) => element.textContent)).toEqual(["Retry"]);
    // Applying: the row stays open, with a spinner where its buttons were.
    expect(applying!.querySelector("button")).toBeNull();
    expect(applying!.querySelector(".dh-spinner")).not.toBeNull();
    expect(applying!.textContent).toContain("Applying…");
    // Nothing is open, but one is still applying: no Accept all and no summary yet.
    expect(buttons().some((element) => element.textContent?.startsWith("Accept all"))).toBe(false);
    expect(host.querySelector(".dhc-review__done")).toBeNull();

    await click(button("Retry"));
    expect(onAccept).toHaveBeenCalledExactlyOnceWith(["3"]);
  });

  it("swaps Accept all for a summary once every proposal is decided", async () => {
    await render(
      <ReviewCard
        review={review}
        state={{ "1": "accepted", "2": "accepted", "3": "skipped", "4": "accepted" }}
        onAccept={() => {}}
        onSkip={() => {}}
      />,
    );
    expect(host.querySelector(".dhc-review__done")?.textContent).toBe("3 accepted · 1 skipped");
    expect(buttons()).toHaveLength(0);
  });
});

describe("TaskList", () => {
  it("marks done, active and pending stages", async () => {
    await render(
      <TaskList
        tasks={[
          { label: "Read the chapter", status: "done" },
          { label: "Write the cards", status: "active" },
          { label: "Check for duplicates", status: "pending" },
        ]}
      />,
    );
    const list = host.querySelector("ol");
    expect(list?.getAttribute("aria-label")).toBe("Plan");
    const [done, active, pending] = [...list!.querySelectorAll("li")];
    expect(done!.querySelector("i")?.className).toBe("ri-check-line");
    expect(active!.querySelector(".dh-spinner")).not.toBeNull();
    expect(active!.querySelector(".dh-shimmer-text")?.textContent).toBe("Write the cards");
    expect(active!.getAttribute("aria-current")).toBe("step");
    expect(pending!.querySelector(".dhc-tasks__dot")).not.toBeNull();
    expect(pending!.querySelector(".dh-shimmer-text")).toBeNull();
  });
});
