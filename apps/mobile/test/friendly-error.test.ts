import { expect, it } from "vitest";
import { UNREACHABLE_MESSAGE, friendlyError, isTransportFailure, serverError } from "../lib/friendly-error";

const api = (status: number, message: string) => Object.assign(new Error(message), { status });

it("shows the server's own message", () => {
  expect(serverError(api(409, "A deck with this name already exists."))).toBe("A deck with this name already exists.");
  expect(friendlyError(api(403, "Upgrade to publish decks."))).toBe("Upgrade to publish decks.");
});

it("never shows a raw network error", () => {
  const offline = new TypeError("Network request failed");
  expect(serverError(offline)).toBe(UNREACHABLE_MESSAGE);
  expect(friendlyError(offline)).toBe(UNREACHABLE_MESSAGE);
  expect(friendlyError(new Error("Request timed out. Please retry."))).toBe(UNREACHABLE_MESSAGE);
  const aborted = Object.assign(new Error("Aborted"), { name: "AbortError" });
  expect(friendlyError(aborted)).toBe(UNREACHABLE_MESSAGE);
});

it("treats anything but an answer as unreachable for a server-only call", () => {
  expect(serverError(new Error("The account changed."))).toBe(UNREACHABLE_MESSAGE);
  expect(serverError(null)).toBe(UNREACHABLE_MESSAGE);
});

it("keeps a message from this device when the call may have run locally", () => {
  expect(friendlyError(new Error("Deck not found"))).toBe("Deck not found");
  expect(friendlyError(undefined, "Could not load your exams.")).toBe("Could not load your exams.");
  expect(isTransportFailure(api(500, "Network request failed"))).toBe(false);
});
