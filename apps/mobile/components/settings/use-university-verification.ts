import { useCallback, useEffect, useRef, useState } from "react";
import {
  ApiError,
  type PendingUniversityVerification,
  type UserProfile,
} from "@deephaus/api-client";
import { api } from "@/lib/api";
import { isApiFailure, UNREACHABLE_MESSAGE } from "@/lib/friendly-error";

/** The code step: who it went to, and when another may be sent. */
type CodeStep = { email: string; university: string; resendAt: number };
type Problem = { text: string; askSupport: boolean };

const toCodeStep = (
  pending: Pick<PendingUniversityVerification, "email" | "university_name" | "resend_in_seconds">,
): CodeStep => ({
  email: pending.email,
  university: pending.university_name,
  resendAt: Date.now() + (pending.resend_in_seconds ?? 60) * 1000,
});

const errorBody = (e: unknown) =>
  (e instanceof ApiError && e.body && typeof e.body === "object" ? e.body : {}) as {
    reason?: string;
    pending?: PendingUniversityVerification;
  };

function toProblem(e: unknown): Problem {
  if (!isApiFailure(e)) return { text: UNREACHABLE_MESSAGE, askSupport: false };
  const { reason } = errorBody(e);
  return {
    text: e instanceof Error && e.message ? e.message : "Something went wrong. Try again.",
    askSupport: reason === "review" || reason === "unknown",
  };
}

/** Seconds until `at`, counting down; 0 once it has passed. */
function useSecondsUntil(at: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (at == null) return;
    setNow(Date.now());
    const timer = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= at) clearInterval(timer);
    }, 1000);
    return () => clearInterval(timer);
  }, [at]);
  return at == null ? 0 : Math.max(0, Math.ceil((at - now) / 1000));
}

/**
 * Verifying a university email: type it, get a code, enter the code. The server
 * remembers a code that was sent, so leaving for the mail app loses nothing.
 */
export function useUniversityVerification({
  profile,
  onProfile,
}: {
  profile: UserProfile | null;
  onProfile: (profile: UserProfile) => void;
}) {
  const [email, setEmailValue] = useState("");
  const [step, setStep] = useState<CodeStep | null>(null);
  const [code, setCodeValue] = useState("");
  /** A verified person asked to verify a different address. */
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState<"send" | "verify" | "remove" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const touched = useRef(false);
  const resendIn = useSecondsUntil(step?.resendAt ?? null);

  const userId = profile?.user_id ?? null;
  const verified = Boolean(profile?.university_email_verified_at);

  useEffect(() => {
    if (!userId) return;
    let active = true;
    api
      .getUniversityVerification()
      .then((state) => {
        if (!active || touched.current) return;
        if (state.pending) {
          setStep(toCodeStep(state.pending));
          setEmailValue(state.pending.email);
        } else if (state.suggested_email) {
          setEmailValue(state.suggested_email);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [userId]);

  const setEmail = useCallback((value: string) => {
    touched.current = true;
    setEmailValue(value);
    setProblem(null);
  }, []);

  const setCode = useCallback((value: string) => {
    setCodeValue(value.replace(/\D/g, "").slice(0, 6));
    setProblem(null);
  }, []);

  const send = useCallback(
    async (address: string) => {
      touched.current = true;
      setBusy("send");
      setProblem(null);
      setNotice(null);
      try {
        const sent = await api.sendUniversityVerification(address.trim());
        if (step?.email === sent.email) setNotice("New code sent. Earlier codes no longer work.");
        setStep(toCodeStep(sent));
        setCodeValue("");
      } catch (e) {
        // A code is already on its way to this address: go and enter it.
        const { pending } = errorBody(e);
        if (pending) {
          setStep(toCodeStep(pending));
          setNotice("We already sent a code to this address. Enter it here.");
        } else {
          setProblem(toProblem(e));
        }
      } finally {
        setBusy(null);
      }
    },
    [step?.email],
  );

  const verify = useCallback(async () => {
    if (!step) return;
    setBusy("verify");
    setProblem(null);
    setNotice(null);
    try {
      const result = await api.verifyUniversityEmail(step.email, code);
      onProfile(result.profile);
      setStep(null);
      setChanging(false);
      setEmailValue("");
      setCodeValue("");
      setNotice("You're verified. University decks from your classmates now show in Community.");
    } catch (e) {
      setProblem(toProblem(e));
      setCodeValue("");
    } finally {
      setBusy(null);
    }
  }, [code, onProfile, step]);

  const remove = useCallback(async () => {
    setBusy("remove");
    setProblem(null);
    setNotice(null);
    try {
      onProfile(await api.updateProfile({ university_id: null }));
      setChanging(false);
    } catch (e) {
      setProblem(toProblem(e));
    } finally {
      setBusy(null);
    }
  }, [onProfile]);

  /** Back to typing an address, for a different one. */
  const changeEmail = useCallback(() => {
    touched.current = true;
    setStep(null);
    setCodeValue("");
    setProblem(null);
    setNotice(null);
    if (verified) setChanging(true);
  }, [verified]);

  const cancelChange = useCallback(() => {
    setChanging(false);
    setEmailValue("");
    setProblem(null);
  }, []);

  return {
    email,
    setEmail,
    step,
    code,
    setCode,
    changing,
    busy,
    problem,
    notice,
    resendIn,
    verified,
    send,
    verify,
    remove,
    changeEmail,
    cancelChange,
  };
}
