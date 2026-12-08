import { describe, expect, it, vi } from "vitest";
import { monitorConfig, monitorRequestAuthorized, monitorSignInPath } from "../monitor-sign-in";

const secret = "s".repeat(40);

function request(authorization?: string) {
  return new Request("https://app.test/api/internal/monitor/sign-in", {
    method: "POST",
    headers: authorization ? { authorization } : {},
  });
}

describe("monitorConfig", () => {
  it("is off unless both the account and a long secret are set", () => {
    expect(monitorConfig({})).toBeNull();
    expect(monitorConfig({ MONITOR_ACCOUNT_EMAIL: "monitor@dekki.ai" })).toBeNull();
    expect(monitorConfig({ MONITOR_SIGN_IN_SECRET: secret })).toBeNull();
    expect(monitorConfig({ MONITOR_ACCOUNT_EMAIL: "monitor@dekki.ai", MONITOR_SIGN_IN_SECRET: "short" })).toBeNull();
    expect(monitorConfig({ MONITOR_ACCOUNT_EMAIL: "not-an-email", MONITOR_SIGN_IN_SECRET: secret })).toBeNull();
    expect(monitorConfig({ MONITOR_ACCOUNT_EMAIL: " Monitor@Dekki.ai ", MONITOR_SIGN_IN_SECRET: secret })).toEqual({
      email: "monitor@dekki.ai",
      secret,
    });
  });
});

describe("monitorRequestAuthorized", () => {
  const config = { email: "monitor@dekki.ai", secret };

  it("accepts only the exact bearer secret", () => {
    expect(monitorRequestAuthorized(request(`Bearer ${secret}`), config)).toBe(true);
    expect(monitorRequestAuthorized(request(), config)).toBe(false);
    expect(monitorRequestAuthorized(request("Bearer wrong"), config)).toBe(false);
    expect(monitorRequestAuthorized(request(`Bearer ${secret}x`), config)).toBe(false);
  });
});

describe("monitorSignInPath", () => {
  const now = Date.parse("2026-12-08T12:00:00Z");
  const monitorUser = {
    id: "monitor-1",
    created_at: "2026-11-01T00:00:00Z",
    user_metadata: { synthetic_monitor: true, onboarding_completed: true },
  };
  const linkFor = (user: object, type = "magiclink") => ({
    data: { user, properties: { hashed_token: "hash+/=", verification_type: type } },
    error: null,
  });
  const adminWith = (generateLink: ReturnType<typeof vi.fn>) => ({
    generateLink,
    createUser: vi.fn().mockResolvedValue({ data: {}, error: null }),
    updateUserById: vi.fn().mockResolvedValue({ data: {}, error: null }),
  });

  it("returns a callback path for the marked monitor account", async () => {
    const admin = adminWith(vi.fn().mockResolvedValue(linkFor(monitorUser)));
    const path = await monitorSignInPath(admin as never, "monitor@dekki.ai", () => now);
    expect(admin.generateLink).toHaveBeenCalledWith({ type: "magiclink", email: "monitor@dekki.ai" });
    expect(admin.createUser).not.toHaveBeenCalled();
    expect(admin.updateUserById).not.toHaveBeenCalled();
    const url = new URL(path, "https://app.test");
    expect(url.pathname).toBe("/auth/callback");
    expect(url.searchParams.get("token_hash")).toBe("hash+/=");
    expect(url.searchParams.get("type")).toBe("magiclink");
    expect(url.searchParams.get("next")).toBe("/dashboard");
  });

  it("marks an account the first link just signed up, and keeps the signup type", async () => {
    const fresh = { id: "monitor-2", created_at: "2026-12-08T11:59:30Z", user_metadata: {} };
    const admin = adminWith(vi.fn().mockResolvedValue(linkFor(fresh, "signup")));
    const path = await monitorSignInPath(admin as never, "monitor@dekki.ai", () => now);
    expect(admin.updateUserById).toHaveBeenCalledWith("monitor-2", {
      user_metadata: { synthetic_monitor: true, onboarding_completed: true },
    });
    expect(new URL(path, "https://app.test").searchParams.get("type")).toBe("signup");
  });

  it("accepts an account the link made a moment 'ahead' of this server's clock", async () => {
    const ahead = { id: "monitor-3", created_at: "2026-12-08T12:00:00.250Z", user_metadata: {} };
    const admin = adminWith(vi.fn().mockResolvedValue(linkFor(ahead, "signup")));
    await monitorSignInPath(admin as never, "monitor@dekki.ai", () => now);
    expect(admin.updateUserById).toHaveBeenCalledWith("monitor-3", {
      user_metadata: { synthetic_monitor: true, onboarding_completed: true },
    });
  });

  it("refuses a new account someone has already signed in to", async () => {
    const used = {
      id: "person-2",
      created_at: "2026-12-08T11:59:00Z",
      last_sign_in_at: "2026-12-08T11:59:30Z",
      user_metadata: {},
    };
    const admin = adminWith(vi.fn().mockResolvedValue(linkFor(used)));
    await expect(monitorSignInPath(admin as never, "monitor@dekki.ai", () => now)).rejects.toThrow("isn't the monitor's");
    expect(admin.updateUserById).not.toHaveBeenCalled();
  });

  it("creates the confirmed, passwordless account when the link can't", async () => {
    const admin = adminWith(
      vi
        .fn()
        .mockResolvedValueOnce({ data: { user: null, properties: null }, error: { status: 404, message: "User not found" } })
        .mockResolvedValueOnce(linkFor(monitorUser)),
    );
    await monitorSignInPath(admin as never, "monitor@dekki.ai", () => now);
    expect(admin.createUser).toHaveBeenCalledWith({
      email: "monitor@dekki.ai",
      email_confirm: true,
      user_metadata: { synthetic_monitor: true, onboarding_completed: true },
    });
    expect(admin.generateLink).toHaveBeenCalledTimes(2);
  });

  it("refuses an older account that isn't the monitor's", async () => {
    const person = { id: "person-1", created_at: "2026-10-01T00:00:00Z", user_metadata: { onboarding_completed: true } };
    const admin = adminWith(vi.fn().mockResolvedValue(linkFor(person)));
    await expect(monitorSignInPath(admin as never, "someone@example.com", () => now)).rejects.toThrow("isn't the monitor's");
    expect(admin.updateUserById).not.toHaveBeenCalled();
  });

  it("throws on other errors", async () => {
    const admin = adminWith(
      vi.fn().mockResolvedValue({ data: { user: null, properties: null }, error: { status: 500, message: "boom" } }),
    );
    await expect(monitorSignInPath(admin as never, "monitor@dekki.ai", () => now)).rejects.toThrow("boom");
    expect(admin.createUser).not.toHaveBeenCalled();
  });
});
