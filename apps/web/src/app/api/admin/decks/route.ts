import { NextResponse } from "next/server";
import { requireAdmin } from "@/lib/admin/access";
import { loadPublisherNames } from "@/lib/community/authors";

const FILTERS = ["all", "verified", "unverified", "reported"] as const;
type Filter = (typeof FILTERS)[number];

/**
 *   GET /api/admin/decks?q=&filter=all|verified|unverified|reported
 *
 * Published decks of every visibility, most learners first, with the
 * publisher's username and how many open reports each has.
 */
export async function GET(request: Request) {
  const { service, response } = await requireAdmin();
  if (response) return response;

  const params = new URL(request.url).searchParams;
  const query = (params.get("q") ?? "").trim().slice(0, 200);
  const filterParam = params.get("filter") ?? "all";
  const filter: Filter = (FILTERS as readonly string[]).includes(filterParam) ? (filterParam as Filter) : "all";

  // Open reports, counted per deck. A few thousand rows at most.
  const { data: flags, error: flagsError } = await service
    .from("deck_flags")
    .select("publication_id")
    .eq("status", "open")
    .limit(10000);
  if (flagsError) return NextResponse.json({ error: "Could not load reports" }, { status: 503 });
  const openReports = new Map<string, number>();
  for (const row of flags ?? []) {
    const id = row.publication_id as string;
    openReports.set(id, (openReports.get(id) ?? 0) + 1);
  }

  let decks = service
    .from("deck_publications")
    .select(
      "id, title, description, publisher_id, visibility, subject, card_count, subscriber_count, avg_rating, rating_count, published_at, content_updated_at, verified_at, verified_by",
    )
    .order("subscriber_count", { ascending: false })
    .limit(100);
  if (query) {
    // Commas and brackets would break the `or` filter; they aren't useful in a title search.
    const needle = query.replace(/[,()*%\\]/g, " ").trim();
    decks = /^[0-9a-f-]{36}$/i.test(needle)
      ? decks.or(`id.eq.${needle},publisher_id.eq.${needle}`)
      : decks.ilike("title", `%${needle}%`);
  }
  if (filter === "verified") decks = decks.not("verified_at", "is", null);
  if (filter === "unverified") decks = decks.is("verified_at", null);
  if (filter === "reported") {
    const ids = [...openReports.keys()];
    if (ids.length === 0) return NextResponse.json({ decks: [] });
    decks = decks.in("id", ids.slice(0, 500));
  }

  const { data, error } = await decks;
  if (error) return NextResponse.json({ error: "Could not load decks" }, { status: 503 });

  const authors = await loadPublisherNames((data ?? []).map((d) => d.publisher_id as string));
  return NextResponse.json({
    decks: (data ?? []).map((d) => ({
      ...d,
      author: authors.get(d.publisher_id as string) ?? null,
      open_reports: openReports.get(d.id as string) ?? 0,
    })),
  });
}
