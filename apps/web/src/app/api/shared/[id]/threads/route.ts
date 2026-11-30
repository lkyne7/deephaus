import { NextResponse } from "next/server";
import { z } from "zod";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { failed, sharedDeckContext } from "@/lib/community/api";
import { createThread, listThreads } from "@/lib/community/discussions";
import { loadUsernames } from "@/lib/community/members";

/** The deck's discussions, latest activity first. `?status=open|resolved`, `?card=<source id>`. */
export const GET = withApiTiming(async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const url = new URL(request.url);
  const status = url.searchParams.get("status");
  const threads = await listThreads(context.service, context.publicationId, {
    status: status === "open" || status === "resolved" ? status : undefined,
    sourceCardId: url.searchParams.get("card") ?? undefined,
  });
  const names = await loadUsernames(context.service, threads.map((t) => t.author_id ?? ""));
  return NextResponse.json({
    threads: threads.map((thread) => ({
      ...thread,
      author: thread.author_id ? (names.get(thread.author_id) ?? null) : null,
      mine: thread.author_id === context.userId,
    })),
  });
}, "GET /api/shared/[id]/threads");

const createSchema = z.object({
  title: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(4000),
  source_card_id: z.string().uuid().nullable().optional(),
});

/** Start a discussion. Anyone who can see the deck. */
export const POST = withApiTiming(async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { context, response } = await sharedDeckContext(params, request);
  if (response) return response;
  const parsed = createSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "Write a title and a first message" }, { status: 400 });
  try {
    const thread = await createThread(context.service, {
      publicationId: context.publicationId,
      authorId: context.userId,
      title: parsed.data.title,
      body: parsed.data.body,
      sourceCardId: parsed.data.source_card_id ?? null,
    });
    return NextResponse.json(thread, { status: 201 });
  } catch (error) {
    return failed(error, "Could not start the discussion");
  }
}, "POST /api/shared/[id]/threads");
