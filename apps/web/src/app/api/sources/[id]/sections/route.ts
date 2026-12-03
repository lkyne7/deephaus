import { NextResponse } from "next/server";
import type { SourceType } from "@deephaus/shared";
import { withApiTiming } from "@/lib/perf/with-api-timing";
import { requireUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { buildSourceChunks } from "@/lib/sources/chunks";
import { describeSection, type SourceSection } from "@/lib/sources/section-names";

/** More blocks than any deck shows; past this the labels fall back to "Section N". */
const MAX_SECTIONS = 3000;
const PAGE = 500;

/**
 * GET /api/sources/:id/sections — a name and opening passage for every block
 * cards cite (`Website::Chunk3`), so card rows can say "Overview of the citric
 * acid cycle" instead of "Section 3" and jump to it. Read from the persisted
 * chunks cards were written from; a source never generated from is chunked
 * from its text the same way.
 */
export const GET = withApiTiming(async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, response } = await requireUser();
  if (response) return response;

  const { id } = await params;
  const supabase = await createClient();
  const { data: source } = await supabase
    .from("sources")
    .select("id, type")
    .eq("id", id)
    .eq("user_id", user!.id)
    .maybeSingle();
  if (!source) return NextResponse.json({ error: "Source not found" }, { status: 404 });

  const sections: Record<string, SourceSection> = {};
  let found = 0;
  for (let offset = 0; offset < MAX_SECTIONS; offset += PAGE) {
    const { data, error } = await supabase
      .from("source_chunks")
      .select("source_ref, content")
      .eq("source_id", id)
      .order("chunk_index", { ascending: true })
      .range(offset, offset + PAGE - 1);
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const row of (data ?? []) as Array<{ source_ref: string; content: string | null }>) {
      sections[row.source_ref] = describeSection(row.source_ref, row.content ?? "");
      found += 1;
    }
    if (!data || data.length < PAGE) break;
  }

  if (found === 0) {
    const { data: row } = await supabase.from("sources").select("raw_text").eq("id", id).maybeSingle();
    const chunks = buildSourceChunks(source.type as SourceType, (row?.raw_text as string | null) ?? "");
    for (const chunk of chunks.slice(0, MAX_SECTIONS)) {
      sections[chunk.sourceRef] = describeSection(chunk.sourceRef, chunk.text);
    }
  }

  return NextResponse.json(
    { sections },
    { headers: { "Cache-Control": "private, max-age=300" } },
  );
}, "GET /api/sources/[id]/sections");
