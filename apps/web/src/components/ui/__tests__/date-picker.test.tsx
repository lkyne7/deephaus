// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DatePicker } from "@/components/ui/date-picker";
import { addMonths, monthCells, monthIndex } from "@/lib/calendar-month";

let root: Root;
let host: HTMLDivElement;
const onChange = vi.fn();

const render = (value: string | null) =>
  act(async () => root.render(<DatePicker aria-label="Exam date" min="2027-01-15" value={value} onChange={onChange} />));
const trigger = () => host.querySelector<HTMLButtonElement>(".dh-date__trigger")!;
const day = (key: string) => host.querySelector<HTMLButtonElement>(`[data-date="${key}"]`);
const calendar = () => host.querySelector('[role="dialog"]');
const press = (key: string, init: KeyboardEventInit = {}) =>
  act(async () => void document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, ...init })));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  onChange.mockClear();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

it("opens on the earliest date, refuses earlier ones, and picks with a click", async () => {
  await render(null);
  expect(trigger().textContent).toBe("Pick a date");
  await act(async () => trigger().click());
  expect(document.activeElement).toBe(day("2027-01-15"));
  expect(day("2027-01-14")!.disabled).toBe(true);
  expect(host.querySelector<HTMLButtonElement>('[aria-label="Previous month"]')!.disabled).toBe(true);

  await act(async () => day("2027-01-20")!.click());
  expect(onChange).toHaveBeenCalledWith("2027-01-20");
  expect(calendar()).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

it("moves by day, week, month and year from the keyboard, never before the earliest date", async () => {
  await render("2027-01-31");
  await act(async () => trigger().click());
  expect(day("2027-01-31")!.getAttribute("aria-pressed")).toBe("true");
  await press("PageDown");
  expect(document.activeElement).toBe(day("2027-02-28"));
  await press("ArrowRight");
  expect(document.activeElement).toBe(day("2027-03-01"));
  await press("PageDown", { shiftKey: true });
  expect(document.activeElement).toBe(day("2028-03-01"));
  await press("PageUp", { shiftKey: true });
  await press("PageUp", { shiftKey: true });
  expect(document.activeElement).toBe(day("2027-01-15"));
});

it("closes on Escape or a click elsewhere without changing the date", async () => {
  await render(null);
  await act(async () => trigger().click());
  await press("Escape");
  expect(calendar()).toBeNull();
  await act(async () => trigger().click());
  await act(async () => void document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true })));
  expect(calendar()).toBeNull();
  expect(onChange).not.toHaveBeenCalled();
});

it("still shows a date that has passed, and opens on the earliest one allowed", async () => {
  await render("2026-11-03");
  expect(trigger().textContent).toContain("2026");
  await act(async () => trigger().click());
  expect(document.activeElement).toBe(day("2027-01-15"));
});

it("builds whole weeks and keeps short months in range", () => {
  const cells = monthCells(monthIndex("2028-02-01"));
  expect(cells.length % 7).toBe(0);
  expect(cells.filter((cell) => cell.inMonth)).toHaveLength(29);
  expect(addMonths("2027-12-31", 2)).toBe("2028-02-29");
});
