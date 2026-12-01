import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";
import { signOutOrForgetSession } from "@/lib/sign-out";

function authReturning(...results: { error: Error | null }[]) {
  const signOut = vi.fn(async () => results.shift() ?? { error: null });
  return { signOut };
}

describe("signOutOrForgetSession", () => {
  it("signs out on the server when it is reachable", async () => {
    const auth = authReturning({ error: null });
    const removeStoredSession = vi.fn(async () => undefined);
    await expect(signOutOrForgetSession(auth, removeStoredSession)).resolves.toEqual({
      error: null,
      offline: false,
    });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
    // Never the default "global" scope: other devices stay signed in.
    expect(auth.signOut).toHaveBeenCalledWith({ scope: "local" });
    expect(removeStoredSession).not.toHaveBeenCalled();
  });

  it("signs out on this device when the server can't be reached", async () => {
    const offline = new AuthRetryableFetchError("Network request failed", 0);
    const auth = authReturning({ error: offline }, { error: null });
    const order: string[] = [];
    const removeStoredSession = vi.fn(async () => {
      order.push("remove");
    });
    auth.signOut.mockImplementation(async (options?: { scope?: string }) => {
      order.push(options?.scope ?? "global");
      return order.length === 1 ? { error: offline } : { error: null };
    });

    await expect(signOutOrForgetSession(auth, removeStoredSession)).resolves.toEqual({
      error: null,
      offline: true,
    });
    // The stored session goes first, so the local sign-out makes no request.
    expect(order).toEqual(["local", "remove", "local"]);
  });

  it("reports a server refusal instead of hiding it", async () => {
    const refused = new AuthApiError("Something went wrong", 500, "unexpected_failure");
    const auth = authReturning({ error: refused });
    const removeStoredSession = vi.fn(async () => undefined);
    await expect(signOutOrForgetSession(auth, removeStoredSession)).resolves.toEqual({
      error: refused,
      offline: false,
    });
    expect(removeStoredSession).not.toHaveBeenCalled();
  });
});
