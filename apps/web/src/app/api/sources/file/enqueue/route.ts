import { NextResponse } from "next/server";
import { MAX_PDF_BYTES } from "@deephaus/shared";
import { z } from "zod";
import { requireUser } from "@/lib/auth";
import {
  getEffectivePlan,
  getPlanUploadLimit,
  type SubscriptionPlan,
} from "@/lib/billing/access";
import {
  localEngineField,
  parseGenerationOptionsFromJson,
} from "@/lib/jobs/source-with-generation";
import { createClient } from "@/lib/supabase/server";

const bodySchema = z
  .object({
    project_id: z.string().uuid(),
    storage_path: z.string().min(1).optional(),
    /**
     * Instead of an upload: the SHA-256 of a PDF this person has added before.
     * The stored copy of that file is copied for the new source, so the browser
     * skips the upload; the worker then reuses the earlier extraction too.
     */
    copy_from_sha256: z.string().regex(/^[0-9a-f]{64}$/).optional(),
    filename: z.string().min(1).max(500),
    file_size: z.number().int().positive().max(MAX_PDF_BYTES),
    mime_type: z.string().optional(),
    extract_images: z.boolean().optional(),
    generate: z.boolean().optional(),
    settings: z.record(z.unknown()).optional(),
    chunk_indices: z.array(z.number().int().min(0)).optional(),
    local_engine: localEngineField,
  })
  .refine((body) => Boolean(body.storage_path) !== Boolean(body.copy_from_sha256), {
    message: "Send either storage_path or copy_from_sha256.",
  });

function safeStorageName(filename: string): string {
  return filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-180);
}

/**
 * Copy this person's stored copy of the file with this hash into the deck's
 * folder, and return the new path; null when no finished extraction of it
 * still has its file. Uses the person's own client, so only their own jobs
 * and files can be read.
 */
async function copyStoredPdf(
  supabase: Awaited<ReturnType<typeof createClient>>,
  userId: string,
  projectId: string,
  sha256: string,
  filename: string,
): Promise<string | null> {
  const { data: jobs } = await supabase
    .from("source_extraction_jobs")
    .select("storage_path")
    .eq("file_sha256", sha256)
    .eq("status", "ready")
    .eq("kind", "extract")
    .order("updated_at", { ascending: false })
    .limit(5);
  const tried = new Set<string>();
  for (const job of (jobs ?? []) as Array<{ storage_path: string | null }>) {
    const from = job.storage_path;
    if (!from || tried.has(from) || !from.startsWith(`${userId}/`) || from.includes("..")) {
      continue;
    }
    tried.add(from);
    const to = `${userId}/${projectId}/${Date.now()}-${safeStorageName(filename)}`;
    const { error } = await supabase.storage.from("pdfs").copy(from, to);
    if (!error) return to;
  }
  return null;
}

function enabled(): boolean {
  const configured =
    process.env.PDF_EXTRACTION_V2 ??
    process.env.NEXT_PUBLIC_PDF_EXTRACTION_V2;
  return configured !== "false";
}

function planUploadLimitResponse(plan: SubscriptionPlan) {
  return NextResponse.json(
    {
      error: `${plan === "basic" ? "Basic" : plan === "plus" ? "Plus" : "Pro"} supports files up to ${Math.round(getPlanUploadLimit(plan) / (1024 * 1024))} MB.${plan === "basic" ? " Upgrade to Plus or Pro for larger uploads." : plan === "plus" ? " Upgrade to Pro for larger uploads." : ""}`,
      code: "PLAN_UPLOAD_LIMIT",
    },
    { status: 402 },
  );
}

export async function POST(request: Request) {
  if (!enabled()) {
    return NextResponse.json({ error: "Hybrid PDF extraction is not enabled." }, { status: 404 });
  }
  const { user, response } = await requireUser();
  if (response) return response;

  try {
    const body = bodySchema.parse(await request.json());
    const plan = await getEffectivePlan(user!.id);
    if (body.file_size > getPlanUploadLimit(plan)) {
      return planUploadLimitResponse(plan);
    }
    if (

      body.mime_type &&
      body.mime_type !== "application/pdf" &&
      !body.filename.toLowerCase().endsWith(".pdf")
    ) {
      return NextResponse.json({ error: "Only PDF files can use this endpoint." }, { status: 400 });
    }

    const supabase = await createClient();
    const { data: project } = await supabase
      .from("projects")
      .select("id")
      .eq("id", body.project_id)
      .eq("user_id", user!.id)
      .single();
    if (!project) {
      return NextResponse.json({ error: "Project not found." }, { status: 404 });
    }

    let storagePath = body.storage_path ?? null;
    if (body.copy_from_sha256) {
      storagePath = await copyStoredPdf(
        supabase,
        user!.id,
        body.project_id,
        body.copy_from_sha256,
        body.filename,
      );
      if (!storagePath) {
        return NextResponse.json(
          { error: "No stored copy of this file.", code: "PDF_NOT_STORED" },
          { status: 409 },
        );
      }
    }
    const expectedPrefix = `${user!.id}/${body.project_id}/`;
    if (!storagePath || !storagePath.startsWith(expectedPrefix) || storagePath.includes("..")) {
      return NextResponse.json({ error: "Invalid storage path." }, { status: 400 });
    }

    const pathParts = storagePath.split("/");
    const objectName = pathParts.pop()!;
    const folder = pathParts.join("/");
    const { data: objects, error: objectError } = await supabase.storage
      .from("pdfs")
      .list(folder, { search: objectName, limit: 10 });
    const stored = objectError ? undefined : objects?.find((item) => item.name === objectName);
    // The size in the request is only what the client says it uploaded. The
    // plan limit, and the size the worker is told, come from the stored object.
    const storedSize = Number(stored?.metadata?.size);
    if (!stored || !Number.isFinite(storedSize) || storedSize <= 0) {
      return NextResponse.json({ error: "Uploaded PDF was not found." }, { status: 409 });
    }
    if (storedSize > getPlanUploadLimit(plan)) {
      return planUploadLimitResponse(plan);
    }

    const { data: source, error: sourceError } = await supabase
      .from("sources")
      .insert({
        project_id: body.project_id,
        type: "pdf",
        title: body.filename,
        raw_text: null,
        storage_path: storagePath,
        page_count: null,
        extract_images: body.extract_images !== false,
      })
      .select()
      .single();
    if (sourceError || !source) {
      throw new Error(sourceError?.message ?? "Could not create source.");
    }

    const generation = parseGenerationOptionsFromJson(body);
    const { data: extractionJob, error: jobError } = await supabase
      .from("source_extraction_jobs")
      .insert({
        source_id: source.id,
        storage_path: storagePath,
        filename: body.filename,
        file_size: storedSize,
        extract_images: body.extract_images !== false,
        requested_generation: {
          generate: generation.generate,
          settings: generation.options.settings,
          chunkIndices: generation.options.chunkIndices,
          localEngine: generation.options.localEngine,
        },
      })
      .select()
      .single();
    if (jobError || !extractionJob) {
      await supabase.from("sources").delete().eq("id", source.id);
      throw new Error(jobError?.message ?? "Could not enqueue PDF extraction.");
    }

    return NextResponse.json(
      { source, extraction_job: extractionJob },
      { status: 202 },
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not enqueue PDF extraction.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
