import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { requireUser, createServiceClient, loadUserProfile } = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createServiceClient: vi.fn(),
  loadUserProfile: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("@/lib/user/profile", async () => ({
  ...(await vi.importActual<typeof import("@/lib/user/profile")>("@/lib/user/profile")),
  loadUserProfile,
}));

import { GET } from "@/app/api/profile/university-email/route";

function storedCode(row: unknown) {
  const query: Record<string, unknown> = {};
  query.select = vi.fn(() => query);
  query.eq = vi.fn(() => query);
  query.maybeSingle = vi.fn(async () => ({ data: row, error: null }));
  createServiceClient.mockReturnValue({ from: vi.fn(() => query) });
}

describe("GET /api/profile/university-email", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    loadUserProfile.mockResolvedValue({ university_email_verified_at: null });
    storedCode(null);
  });

  it("offers a sign-in email that is already a university one", async () => {
    requireUser.mockResolvedValue({ user: { id: "u", email: "Student@mit.edu" }, response: null });
    expect(await (await GET()).json()).toEqual({ pending: null, suggested_email: "student@mit.edu" });

    requireUser.mockResolvedValue({ user: { id: "u", email: "me@gmail.com" }, response: null });
    expect(await (await GET()).json()).toEqual({ pending: null, suggested_email: null });
  });

  it("returns a code that still works, and not an expired one", async () => {
    requireUser.mockResolvedValue({ user: { id: "u", email: "me@gmail.com" }, response: null });
    const row = {
      email: "student@mit.edu",
      university_name: "MIT",
      sent_at: new Date(Date.now() - 5 * 60_000).toISOString(),
      expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
    };
    storedCode(row);
    expect((await (await GET()).json()).pending).toMatchObject({
      email: "student@mit.edu",
      resend_in_seconds: 0,
    });

    storedCode({ ...row, expires_at: new Date(Date.now() - 1000).toISOString() });
    expect((await (await GET()).json()).pending).toBeNull();
  });
});
