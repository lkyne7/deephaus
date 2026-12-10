import type { FeatureIdea, FeedbackContext, FeedbackItem, FeedbackKind } from "@deephaus/shared";
import { MAX_FEEDBACK_SCREENSHOTS, MAX_FEEDBACK_UPLOAD_BYTES } from "@deephaus/shared";
import { analytics } from "@/lib/analytics/client";
import { analyticsPlatform } from "@/lib/analytics/platform";
import { apiFetch } from "@/lib/api/fetch";

export const feedbackKeys = { mine: "/api/feedback", ideas: "/api/feedback/ideas" } as const;

export type MyFeedback = { items: FeedbackItem[] };
export type IdeaList = { ideas: FeatureIdea[] };

/** The most one screenshot may weigh, so that a full set still fits in one request. */
export const SCREENSHOT_MAX_BYTES = Math.floor(MAX_FEEDBACK_UPLOAD_BYTES / MAX_FEEDBACK_SCREENSHOTS);

async function failure(response: Response, fallback: string): Promise<Error> {
  // Some failures (a request too large for the host) answer with a page, not JSON.
  const body = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(body?.error ?? fallback);
}

/** What goes with a report so the problem can be found. The dialog says so. */
export function feedbackContext(pathname: string): FeedbackContext {
  return {
    page: pathname,
    version: process.env.NEXT_PUBLIC_RELEASE_ID ?? "development",
    device: navigator.userAgent,
    screen: `${window.innerWidth}×${window.innerHeight}`,
  };
}

export async function sendFeedback(input: {
  id: string;
  kind: FeedbackKind;
  message: string;
  pathname: string;
  screenshots: File[];
}): Promise<void> {
  const form = new FormData();
  form.set("id", input.id);
  form.set("kind", input.kind);
  form.set("message", input.message);
  form.set("surface", analyticsPlatform());
  form.set("context", JSON.stringify(feedbackContext(input.pathname)));
  for (const file of input.screenshots) form.append("screenshots", file, file.name);

  let response: Response;
  try {
    response = await apiFetch("/api/feedback", { method: "POST", body: form });
  } catch {
    throw new Error("Couldn't reach Dekki. Check your connection and try again.");
  }
  if (!response.ok) throw await failure(response, "Couldn't send your feedback. Please try again.");
  analytics.capture("feedback_sent", { kind: input.kind, screenshots: input.screenshots.length });
}

export async function setIdeaVote(ideaId: string, voted: boolean): Promise<void> {
  let response: Response;
  try {
    response = await apiFetch(`/api/feedback/ideas/${ideaId}/vote`, { method: voted ? "PUT" : "DELETE" });
  } catch {
    throw new Error("Couldn't reach Dekki. Check your connection and try again.");
  }
  if (!response.ok) throw await failure(response, "Couldn't save your vote. Please try again.");
  analytics.capture("idea_vote_changed", { voted });
}
