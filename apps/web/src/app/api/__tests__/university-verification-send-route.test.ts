import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const {
  requireUser,
  createServiceClient,
  resolveUniversityEmail,
  resendSend,
  captureServerException,
} = vi.hoisted(() => ({
  requireUser: vi.fn(),
  createServiceClient: vi.fn(),
  resolveUniversityEmail: vi.fn(),
  resendSend: vi.fn(),
  captureServerException: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/lib/posthog-server", () => ({ captureServerException }));
vi.mock("@/lib/supabase/server", () => ({ createServiceClient }));
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resendSend };
  },
}));
vi.mock("@/lib/user/profile", async () => {
  const actual = await vi.importActual<typeof import("@/lib/user/profile")>("@/lib/user/profile");
  return {
    ...actual,
    createUniversityVerificationCode: vi.fn(() => "123456"),
    hashUniversityVerificationCode: vi.fn(() => "hashed-code"),
    resolveUniversityEmail,
  };
});

import { UniversityEmailError } from "@/lib/user/profile";
import { POST } from "@/app/api/profile/university-email/send/route";

function request(email = "student@mit.edu", universityId?: string) {
  return new Request("https://app.test/api/profile/university-email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, university_id: universityId }),
  });
}

function chain(result: unknown) {
  const value: Record<string, unknown> = {};
  for (const method of ["select", "eq", "upsert", "delete"]) {
    value[method] = vi.fn(() => value);
  }
  value.maybeSingle = vi.fn(async () => result);
  return value;
}

describe("POST /api/profile/university-email/send", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.RESEND_API_KEY = "re_test";
    process.env.UNIVERSITY_VERIFICATION_FROM_EMAIL = "verify@example.com";
    requireUser.mockResolvedValue({ user: { id: "user-1" }, response: null });
    resolveUniversityEmail.mockResolvedValue({
      email: "student@mit.edu",
      universityId: "US:Massachusetts Institute of Technology:mit.edu",
      universityName: "Massachusetts Institute of Technology",
      universityDomain: "mit.edu",
    });
    resendSend.mockResolvedValue({ data: { id: "email-1" }, error: null });
  });

  const sentJustNow = (email: string) => ({
    data: {
      email,
      university_name: "Massachusetts Institute of Technology",
      sent_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    },
    error: null,
  });

  it("returns the code step when a code was just sent to the same address", async () => {
    const lookup = chain(sentJustNow("student@mit.edu"));
    const rpc = vi.fn();
    createServiceClient.mockReturnValue({ from: vi.fn(() => lookup), rpc });
    const response = await POST(request());
    expect(response.status).toBe(429);
    const body = await response.json();
    expect(body).toMatchObject({ reason: "cooldown", pending: { email: "student@mit.edu" } });
    expect(body.pending.resend_in_seconds).toBeGreaterThan(0);
    expect(rpc).not.toHaveBeenCalled();
    expect(resendSend).not.toHaveBeenCalled();
  });

  it("lets someone correct a mistyped address at once", async () => {
    const from = vi
      .fn()
      .mockReturnValueOnce(chain(sentJustNow("studnet@mit.edu")))
      .mockReturnValueOnce(chain({ data: null, error: null }));
    createServiceClient.mockReturnValue({ from, rpc: vi.fn(async () => ({ data: true, error: null })) });
    const response = await POST(request());
    expect(response.status).toBe(200);
    expect(resendSend).toHaveBeenCalledOnce();
  });

  it("stops after the daily limit", async () => {
    const rpc = vi.fn(async () => ({ data: false, error: null }));
    createServiceClient.mockReturnValue({ from: vi.fn(() => chain({ data: null, error: null })), rpc });
    const response = await POST(request());
    expect(response.status).toBe(429);
    expect((await response.json()).reason).toBe("limit");
    expect(resendSend).not.toHaveBeenCalled();
  });

  it("says why an address can't be used", async () => {
    resolveUniversityEmail.mockRejectedValue(new UniversityEmailError("unknown", "Not known"));
    const response = await POST(request());
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Not known", reason: "unknown" });
  });

  it("stores a hashed challenge and sends the code", async () => {
    const lookup = chain({ data: null, error: null });
    const save = chain({ data: null, error: null });
    const from = vi
      .fn()
      .mockReturnValueOnce(lookup)
      .mockReturnValueOnce(save);
    createServiceClient.mockReturnValue({ from, rpc: vi.fn(async () => ({ data: true, error: null })) });

    const universityId = "US:Massachusetts Institute of Technology:mit.edu";
    const response = await POST(request("student@mit.edu", universityId));
    expect(response.status).toBe(200);
    expect(resolveUniversityEmail).toHaveBeenCalledWith("student@mit.edu", universityId);
    expect(save.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        user_id: "user-1",
        email: "student@mit.edu",
        code_hash: "hashed-code",
        attempts: 0,
      }),
    );
    expect(resendSend).toHaveBeenCalledWith(
      expect.objectContaining({
        to: "student@mit.edu",
        subject: expect.stringContaining("123456"),
        text: expect.stringContaining("123456"),
        html: expect.stringContaining("123456"),
      }),
    );
  });

  it("keeps a sent code counted and reports nothing", async () => {
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    createServiceClient.mockReturnValue({ from: vi.fn(() => chain({ data: null, error: null })), rpc });
    expect((await POST(request())).status).toBe(200);
    expect(rpc).toHaveBeenCalledOnce();
    expect(captureServerException).not.toHaveBeenCalled();
  });

  it("reports a failed email, takes the blame and gives the code back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const remove = chain({ data: null, error: null });
    const from = vi
      .fn()
      .mockReturnValueOnce(chain({ data: null, error: null }))
      .mockReturnValueOnce(chain({ data: null, error: null }))
      .mockReturnValueOnce(remove);
    const rpc = vi.fn(async () => ({ data: true, error: null }));
    createServiceClient.mockReturnValue({ from, rpc });
    resendSend.mockResolvedValue({
      data: null,
      error: { name: "validation_error", statusCode: 401, message: "API key is invalid" },
    });

    const response = await POST(request());
    expect(response.status).toBe(502);
    expect((await response.json()).error).toContain("on our side");
    expect(remove.delete).toHaveBeenCalledOnce();
    expect(rpc).toHaveBeenLastCalledWith("refund_api_rate_limit", { p_key: "university-email:user-1" });
    expect(captureServerException).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ message: "University verification email failed: API key is invalid" }),
      expect.objectContaining({ email_status: 401 }),
      "user-1",
    );
  });

  it("still answers when the code can't be given back", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const rpc = vi.fn(async (name: string) =>
      name === "refund_api_rate_limit"
        ? { data: null, error: { message: "no such function" } }
        : { data: true, error: null },
    );
    createServiceClient.mockReturnValue({ from: vi.fn(() => chain({ data: null, error: null })), rpc });
    resendSend.mockResolvedValue({ data: null, error: { name: "application_error", message: "Down" } });
    expect((await POST(request())).status).toBe(502);
    expect(captureServerException).toHaveBeenCalledOnce();
  });

  it("reports missing email settings", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    delete process.env.RESEND_API_KEY;
    expect((await POST(request())).status).toBe(503);
    expect(captureServerException).toHaveBeenCalledOnce();
  });
});
