import "server-only";

import {
  FEEDBACK_IMAGE_TYPES,
  FEEDBACK_SURFACES,
  MAX_FEEDBACK_CHARS,
  MAX_FEEDBACK_SCREENSHOTS,
  MAX_FEEDBACK_UPLOAD_BYTES,
  isFeedbackKind,
  sortIdeas,
  type FeatureIdea,
  type FeedbackContext,
  type FeedbackKind,
  type FeedbackStatus,
  type FeedbackSurface,
} from "@deephaus/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { isUuid } from "@/lib/admin/access";
import { chunk, fetchAllRows } from "@/lib/community/db";
import { pushInboxItems } from "@/lib/community/inbox-push";
import { notify, setInboxPusher, type NewNotification } from "@/lib/community/notifications";
import { sniffImageMediaType } from "@/lib/sources/image-bytes";

// Replies and status changes are pushed to people's devices too.
setInboxPusher(pushInboxItems);

export const FEEDBACK_BUCKET = "feedback-media";
/** How long a screenshot link works. */
const LINK_SECONDS = 60 * 60;

const EXTENSIONS: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };

export type Screenshot = { bytes: Uint8Array; type: string; extension: string };

export type FeedbackSubmission = {
  id: string;
  kind: FeedbackKind;
  message: string;
  surface: FeedbackSurface;
  context: FeedbackContext;
  screenshots: Screenshot[];
};

const CONTEXT_KEYS = ["page", "version", "device", "screen"] as const;

/** Only the fields we ask for, as short text. A page loses its query, which can hold search text. */
export function cleanContext(raw: unknown): FeedbackContext {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = JSON.parse(raw);
    } catch {
      return {};
    }
  }
  if (!value || typeof value !== "object") return {};
  const context: FeedbackContext = {};
  for (const key of CONTEXT_KEYS) {
    const field = (value as Record<string, unknown>)[key];
    if (typeof field !== "string") continue;
    const text = (key === "page" ? field.split(/[?#]/)[0] : field).trim().slice(0, 300);
    if (text) context[key] = text;
  }
  return context;
}

/** The report in a multipart form, or what is wrong with it. */
export async function readSubmission(form: FormData): Promise<FeedbackSubmission | { error: string }> {
  const id = form.get("id");
  const kind = form.get("kind");
  const message = form.get("message");
  const surface = form.get("surface");
  if (typeof id !== "string" || !isUuid(id)) return { error: "Invalid request" };
  if (!isFeedbackKind(kind)) return { error: "Choose what this is about." };
  // A form sends line breaks as CRLF, which would count each one twice.
  const text = typeof message === "string" ? message.replace(/\r\n/g, "\n").trim() : "";
  if (!text) return { error: "Write a message first." };
  if (text.length > MAX_FEEDBACK_CHARS) {
    return { error: `Keep it under ${MAX_FEEDBACK_CHARS.toLocaleString("en-US")} characters.` };
  }

  const files = form.getAll("screenshots").filter((file): file is File => file instanceof File);
  if (files.length > MAX_FEEDBACK_SCREENSHOTS) {
    return { error: `Attach up to ${MAX_FEEDBACK_SCREENSHOTS} screenshots.` };
  }
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_FEEDBACK_UPLOAD_BYTES) {
    return { error: "Those screenshots are too large. Remove one and try again." };
  }
  const screenshots: Screenshot[] = [];
  for (const file of files) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    // What the file really is, whatever its name and reported type say.
    const type = sniffImageMediaType(bytes);
    if (!type || !(FEEDBACK_IMAGE_TYPES as readonly string[]).includes(type)) {
      return { error: "Screenshots must be PNG, JPEG or WebP." };
    }
    screenshots.push({ bytes, type, extension: EXTENSIONS[type] });
  }

  return {
    id: id.toLowerCase(),
    kind,
    message: text,
    surface: (FEEDBACK_SURFACES as readonly unknown[]).includes(surface) ? (surface as FeedbackSurface) : "web",
    context: cleanContext(form.get("context")),
    screenshots,
  };
}

/** Short-lived links for stored screenshots, by path. One that can't be signed is left out. */
export async function signScreenshots(service: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const links = new Map<string, string>();
  for (const batch of chunk(paths, 100)) {
    const { data } = await service.storage.from(FEEDBACK_BUCKET).createSignedUrls(batch, LINK_SECONDS);
    for (const link of data ?? []) if (link.path && link.signedUrl) links.set(link.path, link.signedUrl);
  }
  return links;
}

type IdeaRow = Omit<FeatureIdea, "votes" | "voted"> & { feature_votes: Array<{ count: number }> | null };

/** Every public idea with its votes, and which ones this person voted for. */
export async function loadIdeas(service: SupabaseClient, userId: string): Promise<FeatureIdea[]> {
  const [ideas, mine] = await Promise.all([
    fetchAllRows<IdeaRow>((from, to) =>
      service
        .from("feature_ideas")
        .select("id, title, description, status, created_at, feature_votes(count)")
        .order("created_at", { ascending: false })
        .order("id")
        .range(from, to),
    ),
    fetchAllRows<{ idea_id: string }>((from, to) =>
      service.from("feature_votes").select("idea_id").eq("user_id", userId).order("idea_id").range(from, to),
    ),
  ]);
  const voted = new Set(mine.map((vote) => vote.idea_id));
  return sortIdeas(
    ideas.map(({ feature_votes, ...idea }) => ({
      ...idea,
      votes: feature_votes?.[0]?.count ?? 0,
      voted: voted.has(idea.id),
    })),
  );
}

export function addVote(service: SupabaseClient, ideaId: string, userId: string) {
  return service
    .from("feature_votes")
    .upsert({ idea_id: ideaId, user_id: userId }, { onConflict: "idea_id,user_id", ignoreDuplicates: true });
}

type Told = { id: string; user_id: string; kind: FeedbackKind; message: string };

/** The inbox item for someone whose feedback changed. */
export function feedbackNotice(item: Told, change: { status: FeedbackStatus; note?: string }): NewNotification {
  return {
    user_id: item.user_id,
    kind: "feedback_update",
    data: {
      feedback_id: item.id,
      feedback_kind: item.kind,
      status: change.status,
      excerpt: item.message.slice(0, 140),
      ...(change.note ? { note: change.note } : {}),
    },
  };
}

/**
 * Tell people an idea moved: those whose request became part of it, and once
 * it is done everyone who voted for it.
 */
export async function announceIdea(
  service: SupabaseClient,
  idea: { id: string; title: string; status: FeedbackStatus },
  requests: Told[],
): Promise<void> {
  if (idea.status === "open") return;
  const rows = new Map<string, NewNotification>();
  for (const item of requests) {
    if (!rows.has(item.user_id)) rows.set(item.user_id, feedbackNotice(item, { status: idea.status }));
  }
  if (idea.status === "done") {
    const voters = await fetchAllRows<{ user_id: string }>((from, to) =>
      service.from("feature_votes").select("user_id").eq("idea_id", idea.id).order("user_id").range(from, to),
    );
    for (const { user_id } of voters) {
      if (rows.has(user_id)) continue;
      rows.set(user_id, {
        user_id,
        kind: "feedback_update",
        data: { idea_id: idea.id, status: idea.status, excerpt: idea.title },
      });
    }
  }
  for (const batch of chunk([...rows.values()], 500)) await notify(service, batch);
}
