"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { SettingsLoadingState, type SettingsProfile } from "@/components/settings/settings-shell";

const SUPPORT_EMAIL = "info@dekki.ai";
const CODE_LENGTH = 6;

type Pending = {
  email: string;
  university_name: string;
  resend_in_seconds: number;
};

/** The code step: who it went to, and when another may be sent. */
type CodeStep = { email: string; university: string; resendAt: number };

type Problem = { text: string; reason: string | null };

class RequestProblem extends Error {
  constructor(
    message: string,
    readonly reason: string | null,
    readonly pending: Pending | null,
  ) {
    super(message);
  }
}

async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, {
    credentials: "include",
    ...init,
    headers: init?.body ? { "Content-Type": "application/json" } : undefined,
  }).catch(() => {
    throw new RequestProblem("You seem to be offline. Check your connection and try again.", null, null);
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new RequestProblem(
      body?.error ?? "Something went wrong. Try again.",
      body?.reason ?? null,
      body?.pending ?? null,
    );
  }
  return body as T;
}

const toCodeStep = (pending: Pending): CodeStep => ({
  email: pending.email,
  university: pending.university_name,
  resendAt: Date.now() + pending.resend_in_seconds * 1000,
});

const toProblem = (error: unknown): Problem =>
  error instanceof RequestProblem
    ? { text: error.message, reason: error.reason }
    : { text: "Something went wrong. Try again.", reason: null };

/** Seconds until `at`, counting down; 0 once it has passed. */
function useSecondsUntil(at: number | null): number {
  const [now, setNow] = useState(() => Date.now());
  const left = at == null ? 0 : Math.max(0, Math.ceil((at - now) / 1000));
  useEffect(() => {
    if (at == null) return;
    setNow(Date.now());
    const timer = window.setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= at) window.clearInterval(timer);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [at]);
  return left;
}

type Props = {
  profile: SettingsProfile | null;
  onProfileUpdated: (profile: SettingsProfile) => void;
};

export function UniversitySection({ profile, onProfileUpdated }: Props) {
  const router = useRouter();

  const [email, setEmail] = useState("");
  const [step, setStep] = useState<CodeStep | null>(null);
  const [code, setCode] = useState("");
  /** A verified person asked to verify a different address. */
  const [changing, setChanging] = useState(false);
  const [busy, setBusy] = useState<"send" | "verify" | "remove" | null>(null);
  const [problem, setProblem] = useState<Problem | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const emailTouched = useRef(false);
  const resendIn = useSecondsUntil(step?.resendAt ?? null);

  const userId = profile?.user_id ?? null;
  const universityName = profile?.university_name ?? null;
  const verified = Boolean(profile?.university_email_verified_at);

  // Pick up a code sent before a reload or on another device, and offer the
  // sign-in email when it is already a university one. Best effort.
  useEffect(() => {
    if (!userId) return;
    let active = true;
    requestJson<{ pending: Pending | null; suggested_email: string | null }>(
      "/api/profile/university-email",
    )
      .then((state) => {
        if (!active || emailTouched.current) return;
        if (state.pending) {
          setStep(toCodeStep(state.pending));
          setEmail(state.pending.email);
        } else if (state.suggested_email) {
          setEmail(state.suggested_email);
        }
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [userId]);

  const sendCode = useCallback(
    async (address: string) => {
      emailTouched.current = true;
      setBusy("send");
      setProblem(null);
      setNotice(null);
      try {
        const sent = await requestJson<Pending>("/api/profile/university-email/send", {
          method: "POST",
          body: JSON.stringify({ email: address }),
        });
        setNotice(step?.email === sent.email ? "New code sent. Earlier codes no longer work." : null);
        setStep(toCodeStep(sent));
        setCode("");
      } catch (error) {
        // A code is already on its way to this address: go and enter it.
        if (error instanceof RequestProblem && error.pending) {
          setStep(toCodeStep(error.pending));
          setNotice("We already sent a code to this address. Enter it here.");
        } else {
          setProblem(toProblem(error));
        }
      } finally {
        setBusy(null);
      }
    },
    [step?.email],
  );

  if (!profile) {
    return <SettingsLoadingState label="Loading university details…" />;
  }

  async function verifyCode(value: string) {
    if (!step || busy || value.length !== CODE_LENGTH) return;
    setBusy("verify");
    setProblem(null);
    setNotice(null);
    try {
      const body = await requestJson<{ profile: SettingsProfile }>(
        "/api/profile/university-email/verify",
        { method: "POST", body: JSON.stringify({ email: step.email, code: value }) },
      );
      onProfileUpdated({ ...profile!, ...body.profile });
      setStep(null);
      setChanging(false);
      setEmail("");
      setCode("");
      setNotice(
        "You're verified. University decks from your classmates now show in Community, and you can share your own decks with your university.",
      );
      router.refresh();
    } catch (error) {
      setProblem(toProblem(error));
      setCode("");
    } finally {
      setBusy(null);
    }
  }

  async function removeUniversity() {
    const confirmed = window.confirm(
      verified
        ? "Remove your university verification? You won't see university decks you haven't added. You can verify again at any time."
        : "Remove your university?",
    );
    if (!confirmed) return;

    setBusy("remove");
    setProblem(null);
    setNotice(null);
    try {
      const updated = await requestJson<SettingsProfile>("/api/profile", {
        method: "PATCH",
        body: JSON.stringify({ university_id: null }),
      });
      onProfileUpdated({ ...profile!, ...updated });
      setChanging(false);
      router.refresh();
    } catch (error) {
      setProblem(toProblem(error));
    } finally {
      setBusy(null);
    }
  }

  function submitEmail(event: FormEvent) {
    event.preventDefault();
    if (!busy && email.trim()) void sendCode(email.trim());
  }

  function submitCode(event: FormEvent) {
    event.preventDefault();
    void verifyCode(code);
  }

  function leaveCodeStep() {
    emailTouched.current = true;
    setStep(null);
    setCode("");
    setProblem(null);
    setNotice(null);
    if (verified) setChanging(true);
  }

  const showEmailForm = !step && (!verified || changing);
  const askSupport = problem?.reason === "review" || problem?.reason === "unknown";

  return (
    <section className="dhs-sec">
      <div className="dhs-sec-head">
        <h2>University</h2>
        {verified && universityName ? (
          <span className="dh-pill dh-pill--accent">
            <i className="ri-verified-badge-fill" aria-hidden />
            Verified
          </span>
        ) : null}
      </div>
      <p className="dhs-lede">
        Verify your university email to see decks shared only with your university, and to share your
        own that way.
      </p>

      {universityName ? (
        <div className="dhs-row">
          <div className="dhs-row__main">
            <div className="dhs-row__title">{universityName}</div>
            <div className="dhs-muted">{verified ? profile.university_email : "Not verified yet"}</div>
          </div>
          {verified && !changing && !step ? (
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              onClick={() => {
                setChanging(true);
                setNotice(null);
              }}
              disabled={busy != null}
            >
              Change
            </button>
          ) : null}
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={() => void removeUniversity()}
            disabled={busy != null}
          >
            {busy === "remove" ? "Removing…" : "Remove"}
          </button>
        </div>
      ) : null}

      {showEmailForm ? (
        <form onSubmit={submitEmail} noValidate>
          <div className="dhs-field-action">
            <div className="field">
              <label className="field-label" htmlFor="settings-university-email">
                {verified ? "New university email" : "University email"}
              </label>
              <input
                id="settings-university-email"
                type="email"
                className="input"
                value={email}
                onChange={(e) => {
                  emailTouched.current = true;
                  setEmail(e.target.value);
                  setProblem(null);
                }}
                placeholder="you@university.edu"
                autoComplete="email"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus={changing}
                aria-invalid={problem ? true : undefined}
                aria-describedby={problem ? "settings-university-problem" : undefined}
              />
            </div>
            <button type="submit" className="btn btn-primary" disabled={busy != null || !email.trim()}>
              {busy === "send" ? "Sending…" : "Send code"}
            </button>
            {changing ? (
              <button
                type="button"
                className="btn btn-ghost"
                disabled={busy != null}
                onClick={() => {
                  setChanging(false);
                  setEmail("");
                  setProblem(null);
                }}
              >
                Cancel
              </button>
            ) : null}
          </div>
          {changing ? (
            <p className="dhs-muted" style={{ marginTop: 8 }}>
              You stay verified with your current email until you enter the new code.
            </p>
          ) : null}
        </form>
      ) : null}

      {step ? (
        <form className="dhs-confirm" onSubmit={submitCode}>
          <p>
            Enter the six-digit code we sent to <strong>{step.email}</strong> to verify you&apos;re at{" "}
            <strong>{step.university}</strong>. It can take a few minutes; check junk mail too.
          </p>
          <div className="dhs-inline">
            <input
              className="input dhs-code-input"
              value={code}
              onChange={(e) => {
                const next = e.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
                setCode(next);
                if (next.length === CODE_LENGTH && next !== code) void verifyCode(next);
              }}
              inputMode="numeric"
              autoComplete="one-time-code"
              aria-label="Verification code"
              aria-invalid={problem ? true : undefined}
              aria-describedby={problem ? "settings-university-problem" : undefined}
              placeholder="000000"
              readOnly={busy === "verify"}
              autoFocus
            />
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={busy != null || code.length !== CODE_LENGTH}
            >
              {busy === "verify" ? "Verifying…" : "Verify"}
            </button>
          </div>
          <div className="dhs-inline" style={{ marginTop: 10 }}>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={busy != null || resendIn > 0}
              onClick={() => void sendCode(step.email)}
            >
              {busy === "send" ? "Sending…" : resendIn > 0 ? `Send again in ${resendIn}s` : "Send a new code"}
            </button>
            <button type="button" className="btn btn-ghost btn-sm" disabled={busy != null} onClick={leaveCodeStep}>
              Use a different email
            </button>
          </div>
        </form>
      ) : null}

      {problem ? (
        <p className="dhs-error" id="settings-university-problem" role="alert">
          {problem.text}
          {askSupport ? (
            <>
              {" "}
              If it&apos;s your university, write to{" "}
              <a href={`mailto:${SUPPORT_EMAIL}?subject=${encodeURIComponent("Add my university")}`}>
                {SUPPORT_EMAIL}
              </a>{" "}
              from that address and we&apos;ll look into adding it.
            </>
          ) : null}
        </p>
      ) : null}
      <p className="dhs-muted" role="status" style={notice ? { marginTop: 10 } : undefined}>
        {notice}
      </p>
    </section>
  );
}
