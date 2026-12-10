import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { beforeEach, expect, it, vi } from "vitest";

const replace = vi.hoisted(() => vi.fn());
const auth = vi.hoisted(() => ({
  verifyOtp: vi.fn(),
  getSession: vi.fn(),
  updateUser: vi.fn(async () => ({ data: { user: null }, error: null })),
  signInWithOAuth: vi.fn(async () => ({ data: { url: "https://provider.test" }, error: null })),
  exchangeCodeForSession: vi.fn(),
}));
const signInWithAppleNative = vi.hoisted(() => vi.fn());

vi.mock("expo-router", () => ({ router: { replace } }));
vi.mock("expo-linking", () => ({ createURL: (path: string) => `deephaus://${path}` }));
vi.mock("expo-web-browser", () => ({
  maybeCompleteAuthSession: () => undefined,
  openAuthSessionAsync: async () => ({ type: "success", url: "deephaus://auth/callback?code=one" }),
}));
vi.mock("react-native", () => ({ Alert: { alert: vi.fn() }, Platform: { OS: "ios" } }));
vi.mock("@/lib/config", () => ({ AUTH_SCHEME: "deephaus", SUPABASE_URL: "", authStorage: {}, supabase: { auth } }));
vi.mock("@/lib/captcha", () => ({ getCaptchaToken: async () => undefined }));
vi.mock("@/lib/native-sign-in", () => ({
  signInWithAppleNative,
  signInWithGoogleNative: async () => ({ status: "unavailable" }),
  signOutNativeProviders: vi.fn(),
}));
vi.mock("@/lib/auth-session", () => ({}));
vi.mock("@/lib/billing", () => ({}));
vi.mock("@/lib/insights-cache", () => ({}));
vi.mock("@/lib/screen-cache", () => ({}));
vi.mock("@/lib/posthog", () => ({ posthog: { capture: vi.fn() }, analyticsContext: {} }));
vi.mock("@/lib/powersync", () => ({}));

import { AuthProvider, useAuth } from "../lib/auth-context";

const newAccount = { id: "new", created_at: "2027-01-10T00:00:00Z", user_metadata: {}, app_metadata: {} };
const setUp = { ...newAccount, id: "old", user_metadata: { onboarding_completed: true } };

function authContext() {
  let value: ReturnType<typeof useAuth> | null = null;
  function Read() {
    value = useAuth();
    return null;
  }
  renderToString(createElement(AuthProvider, null, createElement(Read)));
  return value!;
}

beforeEach(() => replace.mockClear());

// The sign-in screen has already sent a new account to setup by the time these
// finish, so going to Home here would take it away again.
it.each([
  [newAccount, "/onboarding"],
  [setUp, "/home"],
])("an emailed code, Apple and the browser all lead to the same place (%#)", async (user, href) => {
  auth.verifyOtp.mockResolvedValue({ data: { user }, error: null });
  expect(await authContext().verifyEmailCode("a@example.test", "123456")).toBeNull();
  expect(replace).toHaveBeenLastCalledWith(href);

  signInWithAppleNative.mockResolvedValue({ status: "signed-in", user });
  expect(await authContext().signInWithProvider("apple")).toBeNull();
  expect(replace).toHaveBeenLastCalledWith(href);

  auth.exchangeCodeForSession.mockResolvedValue({ data: { user }, error: null });
  auth.getSession.mockResolvedValue({ data: { session: { user } } });
  expect(await authContext().signInWithProvider("google")).toBeNull();
  expect(replace).toHaveBeenLastCalledWith(href);
  expect(replace).toHaveBeenCalledTimes(3);
});
