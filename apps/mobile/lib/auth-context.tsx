import { isFirstSignIn, recordTermsAcceptance, signupMethod } from "@deephaus/shared";
import type { Session, User } from "@supabase/supabase-js";
import * as Linking from "expo-linking";
import * as WebBrowser from "expo-web-browser";
import { router } from "expo-router";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { Alert, Platform } from "react-native";
import { studySitting } from "@/lib/study/sitting";
import { parseAuthCallback } from "@/lib/auth-callback";
import { getCaptchaToken } from "@/lib/captcha";
import { sendEmailCode, verifyEmailCode } from "@/lib/auth-email-code";
import {
  signInWithAppleNative,
  signInWithGoogleNative,
  signOutNativeProviders,
} from "@/lib/native-sign-in";
import {
  loadStoredSession,
  peekStoredSession,
  prepareExplicitSignOut,
  completeExplicitSignOut,
  cancelExplicitSignOut,
} from "@/lib/auth-session";
import { configureBilling, logOutBilling } from "@/lib/billing";
import { AUTH_SCHEME, SUPABASE_URL, authStorage, supabase } from "@/lib/config";
import { clearInsights } from "@/lib/insights-cache";
import { signedInHref } from "@/lib/onboarding";
import { clearScreenCache } from "@/lib/screen-cache";
import { forgetSharedReads } from "@/lib/shared-read";
import { signOutOrForgetSession } from "@/lib/sign-out";
import { analyticsContext, posthog } from "@/lib/posthog";
import { teardownPowerSync, waitForPowerSyncUploads } from "@/lib/powersync";

WebBrowser.maybeCompleteAuthSession();
const processedAuthCodes = new Map<string, Promise<void>>();

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  loading: boolean;
  recovering: boolean;
  finishRecovery: () => void;
  signInWithPassword: (
    email: string,
    password: string,
  ) => Promise<string | null>;
  /** Emails a sign-in code; new addresses get an account. */
  sendEmailCode: (email: string) => Promise<string | null>;
  verifyEmailCode: (email: string, code: string) => Promise<string | null>;
  signInWithProvider: (provider: "google" | "apple") => Promise<string | null>;
  resetPassword: (email: string) => Promise<string | null>;
  /**
   * `discardUnsynced` skips the wait for pending uploads and the question
   * about them: after account deletion the server refuses them anyway.
   */
  signOut: (options?: { discardUnsynced?: boolean }) => Promise<void>;
};

const AuthContext = createContext<AuthContextValue | null>(null);

function captureFirstSignIn(user: User | null) {
  if (user && isFirstSignIn(user)) {
    posthog.capture("user_signed_up", { method: signupMethod(user) });
  }
}

/**
 * Where signing in leads: setup for a new account, Home for the rest. The
 * sign-in screen redirects the same way as soon as the session arrives, and
 * this runs after it, so a plain "/home" here would take setup away again.
 */
function openSignedIn(user: User | null | undefined) {
  router.replace(user ? signedInHref(user) : "/home");
}

async function handleAuthCallback(
  url: string,
): Promise<"login" | "recovery" | null> {
  const parsed = parseAuthCallback(url, AUTH_SCHEME);
  if (!parsed) return null;
  const { code, accessToken, refreshToken, recovery } = parsed;
  if (code) {
    let exchange = processedAuthCodes.get(code);
    if (!exchange) {
      exchange = supabase.auth
        .exchangeCodeForSession(code)
        .then(({ data, error }) => {
          if (error) {
            processedAuthCodes.delete(code);
            throw error;
          }
          captureFirstSignIn(data.user);
          void recordTermsAcceptance(supabase, data.user);
        });
      processedAuthCodes.set(code, exchange);
      if (processedAuthCodes.size > 20)
        processedAuthCodes.delete(processedAuthCodes.keys().next().value!);
    }
    await exchange;
  } else if (accessToken && refreshToken) {
    const { data, error } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    });
    if (error) throw error;
    captureFirstSignIn(data.user);
    void recordTermsAcceptance(supabase, data.user);
  } else {
    throw new Error("This sign-in link is incomplete. Request a new link.");
  }
  return recovery ? "recovery" : "login";
}

/** A Turnstile token for Supabase Auth, or the message to show instead. */
async function captchaOrMessage(): Promise<{ token?: string; message?: string }> {
  try {
    return { token: await getCaptchaToken() };
  } catch (error) {
    return { message: error instanceof Error ? error.message : "The security check did not complete." };
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const [recovering, setRecovering] = useState(false);
  const finishRecovery = useCallback(() => setRecovering(false), []);

  useEffect(() => {
    let mounted = true;
    let authRevision = 0;

    // The saved sign-in first, straight from the device, so the app opens on
    // its screens; the checked one (which may wait on the network to renew its
    // token) replaces it when it arrives.
    let checked = false;
    void peekStoredSession().then((saved) => {
      if (mounted && authRevision === 0 && !checked && saved) {
        setSession(saved);
        setLoading(false);
      }
    });

    void loadStoredSession()
      .then((nextSession) => {
        checked = true;
        if (mounted && authRevision === 0) {
          setSession(nextSession);
          setLoading(false);
        }
      })
      .catch(() => {
        checked = true;
        if (mounted && authRevision === 0) {
          // The saved sign-in stays on show if the check itself failed.
          setSession((current) => current ?? null);
          setLoading(false);
        }
      });

    const { data: authListener } = supabase.auth.onAuthStateChange(
      (event, nextSession) => {
        const revision = ++authRevision;
        if (event === "PASSWORD_RECOVERY") setRecovering(true);
        if (event === "SIGNED_OUT") setRecovering(false);
        if (nextSession) {
          setSession(nextSession);
          setLoading(false);
        } else {
          // Run outside auth-js's callback lock. Automatic expiry retains local
          // access; explicit sign-out returns null from loadStoredSession.
          void Promise.resolve()
            .then(loadStoredSession)
            .then((local) => {
              if (mounted && authRevision === revision) {
                setSession(local);
                setLoading(false);
              }
            })
            .catch(() => {
              if (mounted && authRevision === revision) setLoading(false);
            });
        }
      },
    );

    const handleLink = async (url: string) => {
      try {
        const outcome = await handleAuthCallback(url);
        if (!mounted || !outcome) return;
        setRecovering(outcome === "recovery");
        if (outcome === "recovery") {
          router.replace("/auth/reset-password");
          return;
        }
        const {
          data: { session: linked },
        } = await supabase.auth.getSession();
        if (!mounted) return;
        openSignedIn(linked?.user);
      } catch {
        if (mounted) {
          router.replace("/");
          Alert.alert(
            "Sign-in link failed",
            "This link could not be verified. Please request a new link and try again.",
          );
        }
      }
    };
    const linkingSub = Linking.addEventListener("url", ({ url }) => {
      void handleLink(url);
    });
    void Linking.getInitialURL()
      .then((url) => {
        if (url) void handleLink(url);
      })
      .catch(() => undefined);

    return () => {
      mounted = false;
      authListener.subscription.unsubscribe();
      linkingSub.remove();
    };
  }, []);

  // Answers kept for the finish page hold card text: they never outlive the account.
  useEffect(() => studySitting.clear(), [session?.user.id]);

  useEffect(() => {
    if (loading) return;
    if (session?.user.id) {
      void configureBilling(session.user.id);
      const displayName =
        (session.user.user_metadata?.full_name as string | undefined) ??
        (session.user.user_metadata?.name as string | undefined);
      posthog.identify(session.user.id, {
        $set: {
          ...(session.user.email ? { email: session.user.email } : {}),
          ...(displayName ? { name: displayName } : {}),
        },
        // First surface seen since this shipped; not the signup surface for
        // accounts that already existed.
        $set_once: { first_platform: Platform.OS },
      });
    } else {
      void logOutBilling().catch(() => undefined);
    }
  }, [loading, session?.user.id]);

  const signInWithPassword = useCallback(
    async (email: string, password: string) => {
      const captcha = await captchaOrMessage();
      if (captcha.message) return captcha.message;
      const { error } = await supabase.auth.signInWithPassword({
        email,
        password,
        options: captcha.token ? { captchaToken: captcha.token } : undefined,
      });
      return error?.message ?? null;
    },
    [],
  );

  const sendCode = useCallback(sendEmailCode, []);

  const verifyCode = useCallback(async (email: string, code: string) => {
    const result = await verifyEmailCode(email, code);
    if ("error" in result) return result.error;
    captureFirstSignIn(result.user);
    openSignedIn(result.user);
    return null;
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    const captcha = await captchaOrMessage();
    if (captcha.message) return captcha.message;
    const redirectTo = Linking.createURL("auth/callback", {
      queryParams: { recovery: "1" },
    });
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo,
      ...(captcha.token ? { captchaToken: captcha.token } : {}),
    });
    return error?.message ?? null;
  }, []);

  const signInWithProvider = useCallback(
    async (provider: "google" | "apple") => {
      // The system sheet first (Face ID for Apple, the account picker for
      // Google); the browser only where native sign-in isn't set up.
      const native =
        provider === "apple" ? await signInWithAppleNative() : await signInWithGoogleNative();
      if (native.status === "canceled") return "Sign in was canceled.";
      if (native.status === "error") return native.message;
      if (native.status === "signed-in") {
        captureFirstSignIn(native.user);
        await recordTermsAcceptance(supabase, native.user);
        openSignedIn(native.user);
        return null;
      }

      const redirectTo = Linking.createURL("auth/callback");
      const { data, error } = await supabase.auth.signInWithOAuth({
        provider,
        options: {
          redirectTo,
          skipBrowserRedirect: true,
        },
      });
      if (error) return error.message;
      if (!data.url)
        return "The authentication provider did not return a sign-in URL.";

      const result = await WebBrowser.openAuthSessionAsync(
        data.url,
        redirectTo,
      );
      if (result.type === "cancel" || result.type === "dismiss")
        return "Sign in was canceled.";
      if (result.type !== "success" || !result.url)
        return "Sign in could not be completed.";

      try {
        const outcome = await handleAuthCallback(result.url);
        if (!outcome) return "Sign in could not be completed.";
        const {
          data: { session: signedIn },
        } = await supabase.auth.getSession();
        openSignedIn(signedIn?.user);
        return null;
      } catch (callbackError) {
        return callbackError instanceof Error
          ? callbackError.message
          : "Sign in could not be completed.";
      }
    },
    [],
  );

  const signOut = useCallback(async (options?: { discardUnsynced?: boolean }) => {
    const completeSignOut = async () => {
      await prepareExplicitSignOut();
      try {
        // Offline (the usual reason uploads can't drain) this signs out on the
        // device alone, so "Discard and sign out" still clears the session and
        // the local replica.
        const { error } = await signOutOrForgetSession(supabase.auth, () =>
          authStorage.removeItem(
            `sb-${new URL(SUPABASE_URL).hostname.split(".")[0]}-auth-token`,
          ),
        );
        if (error) throw error;
      } catch (error) {
        cancelExplicitSignOut();
        Alert.alert("Sign out failed", error instanceof Error ? error.message : "Please try again.");
        return;
      }
      await completeExplicitSignOut();
      await signOutNativeProviders();
      await teardownPowerSync();
      await clearInsights();
      await clearScreenCache();
      forgetSharedReads();
      await logOutBilling().catch(() => undefined);
      posthog.capture("user_signed_out");
      posthog.reset();
      void posthog.register(analyticsContext);
      // Settings is a modal over the app. Replacing only the modal would leave
      // the app's screen in the stack under the sign-in screen, and the next
      // sign-in would put a second copy of the app on top of it.
      if (router.canDismiss()) router.dismissAll();
      router.replace("/");
    };

    if (options?.discardUnsynced || (await waitForPowerSyncUploads())) {
      await completeSignOut();
      return;
    }

    Alert.alert(
      "Offline changes haven’t synced",
      "You can stay signed in and try again later, or discard the unsynced changes and sign out.",
      [
        { text: "Stay signed in", style: "cancel" },
        {
          text: "Discard and sign out",
          style: "destructive",
          onPress: () => {
            void completeSignOut();
          },
        },
      ],
    );
  }, []);

  const value = useMemo(
    () => ({
      session,
      user: session?.user ?? null,
      loading,
      recovering,
      finishRecovery,
      signInWithPassword,
      sendEmailCode: sendCode,
      verifyEmailCode: verifyCode,
      signInWithProvider,
      resetPassword,
      signOut,
    }),
    [
      session,
      loading,
      recovering,
      finishRecovery,
      signInWithPassword,
      sendCode,
      verifyCode,
      signInWithProvider,
      resetPassword,
      signOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
