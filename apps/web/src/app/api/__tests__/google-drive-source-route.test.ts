import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/perf/with-api-timing", () => ({
  withApiTiming: <T,>(handler: T) => handler,
}));

const {
  requireUser,
  createClient,
  googleDriveFetch,
  persistFileSource,
  persistFileSourceAndGenerate,
  enqueueSourcePreviewJob,
  getPlanUploadLimit,
} = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createClient: vi.fn(),
  googleDriveFetch: vi.fn(),
  persistFileSource: vi.fn(),
  persistFileSourceAndGenerate: vi.fn(),
  enqueueSourcePreviewJob: vi.fn(),
  getPlanUploadLimit: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createClient }));
vi.mock("@/lib/billing/access", () => ({
  requirePlan: vi.fn().mockResolvedValue(null),
  getPlanPriority: vi.fn().mockResolvedValue(1),
  getEffectivePlan: vi.fn().mockResolvedValue("plus"),
  getPlanUploadLimit,
}));
vi.mock("@/lib/google-drive/client", () => ({
  GoogleDriveAuthError: class GoogleDriveAuthError extends Error {},
  GoogleDriveNotConnectedError: class GoogleDriveNotConnectedError extends Error {},
  googleDriveFetch,
}));
vi.mock("@/lib/sources/persist-file-source", () => ({
  persistFileSource,
  persistFileSourceAndGenerate,
}));
vi.mock("@/lib/sources/preview", () => ({ enqueueSourcePreviewJob }));

import { POST } from "@/app/api/sources/google-drive/route";

function projectChain(found = true) {
  const chain = {
    select: vi.fn(),
    eq: vi.fn(),
    single: vi.fn(async () => ({
      data: found ? { id: "project-1" } : null,
      error: found ? null : { message: "not found" },
    })),
  };
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  return chain;
}

/** A client for the PDF path: project lookup, storage upload, source and job inserts. */
function pdfClient() {
  const upload = vi.fn(async () => ({ error: null }));
  const inserts: Record<string, Record<string, unknown>> = {};
  const insertChain = (table: string) => ({
    insert: vi.fn((row: Record<string, unknown>) => {
      inserts[table] = row;
      return { select: () => ({ single: async () => ({ data: { id: `${table}-1`, ...row }, error: null }) }) };
    }),
  });
  const client = {
    from: vi.fn((table: string) => (table === "projects" ? projectChain() : insertChain(table))),
    storage: { from: vi.fn(() => ({ upload, remove: vi.fn(async () => ({ error: null })) })) },
  };
  return { client, upload, inserts };
}

function drivePdf(name: string, bytes: number) {
  googleDriveFetch
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ id: "drive_file_1", name, mimeType: "application/pdf" }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    )
    .mockResolvedValueOnce(new Response(new Uint8Array(bytes).fill(37), { status: 200 }));
}

function request(fileId = "drive_file_1") {
  return new Request("https://app.test/api/sources/google-drive", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      project_id: "00000000-0000-4000-8000-000000000001",
      file_id: fileId,
    }),
  });
}

describe("POST /api/sources/google-drive", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
    createClient.mockResolvedValue({ from: vi.fn(() => projectChain()) });
    persistFileSource.mockResolvedValue({
      source: { id: "source-1", type: "docx", title: "Study notes.docx" },
      storageWarning: null,
    });
    getPlanUploadLimit.mockReturnValue(50 * 1024 * 1024);
  });

  it("stores a Drive PDF under a plain storage name and keeps its real name as the title", async () => {
    const { client, upload, inserts } = pdfClient();
    createClient.mockResolvedValue(client);
    drivePdf("Résumé – 講義 notes.pdf", 2048);

    const response = await POST(request());
    expect(response.status).toBe(202);
    const storagePath = (upload.mock.calls[0] as unknown[])[0] as string;
    expect(storagePath).toMatch(/^user-1\/00000000-0000-4000-8000-000000000001\/\d+-[a-zA-Z0-9._-]+\.pdf$/);
    expect(inserts.sources).toMatchObject({ title: "Résumé – 講義 notes.pdf", storage_path: storagePath });
    expect(inserts.source_extraction_jobs).toMatchObject({
      filename: "Résumé – 講義 notes.pdf",
      storage_path: storagePath,
      file_size: 2048,
    });
  });

  it("applies the plan's upload limit to a Drive PDF before storing it", async () => {
    const { client, upload } = pdfClient();
    createClient.mockResolvedValue(client);
    getPlanUploadLimit.mockReturnValue(1024);
    drivePdf("Big book.pdf", 2048);

    const response = await POST(request());
    expect(response.status).toBe(422);
    expect(((await response.json()) as { error: string }).error).toMatch(/too large for your plan/);
    expect(upload).not.toHaveBeenCalled();
  });

  it("re-fetches metadata and exports Google Docs as DOCX", async () => {
    googleDriveFetch
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: "drive_file_1",
            name: "Study notes",
            mimeType: "application/vnd.google-apps.document",
            webViewLink: "https://docs.google.com/document/d/drive_file_1/edit",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(new Uint8Array([80, 75, 3, 4]), {
          status: 200,
          headers: { "Content-Type": "application/octet-stream" },
        }),
      );

    const response = await POST(request());
    expect(response.status).toBe(201);
    expect(googleDriveFetch.mock.calls[1]?.[1]).toContain("/export?mimeType=");
    expect(googleDriveFetch.mock.calls[1]?.[1]).toContain(
      encodeURIComponent(
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      ),
    );
    expect(persistFileSource).toHaveBeenCalledWith(
      expect.objectContaining({
        filename: "Study notes.docx",
        mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        externalUrl: "https://docs.google.com/document/d/drive_file_1/edit",
      }),
    );
  });

  it("rejects unsupported selected file types", async () => {
    googleDriveFetch.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          id: "drive_file_1",
          name: "Archive",
          mimeType: "application/zip",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );

    const response = await POST(request());
    expect(response.status).toBe(422);
    expect(persistFileSource).not.toHaveBeenCalled();
  });

  it("does not call Drive when the project is not owned", async () => {
    createClient.mockResolvedValue({ from: vi.fn(() => projectChain(false)) });
    const response = await POST(request());
    expect(response.status).toBe(404);
    expect(googleDriveFetch).not.toHaveBeenCalled();
  });
});
