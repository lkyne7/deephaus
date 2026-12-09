"use client";

import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { createClient } from "@/lib/supabase/client";
import "./admin.css";

type GateState =
  | { kind: "checking" }
  | { kind: "ready" }
  | { kind: "challenge"; factorId: string }
  | { kind: "enroll"; factorId: string; qr: string; secret: string }
  | { kind: "error"; message: string };

/**
 * Admin tools need a second step: a code from an authenticator app. The first
 * visit sets one up (QR code), later visits ask for a code once per session.
 */
export function AdminGate({ children }: { children: ReactNode }) {
  const [state, setState] = useState<GateState>({ kind: "checking" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    const supabase = createClient();
    const level = await supabase.auth.mfa.getAuthenticatorAssuranceLevel();
    if (level.error) return setState({ kind: "error", message: level.error.message });
    if (level.data.currentLevel === "aal2") return setState({ kind: "ready" });

    const factors = await supabase.auth.mfa.listFactors();
    if (factors.error) return setState({ kind: "error", message: factors.error.message });
    const verified = factors.data.totp[0];
    if (verified) return setState({ kind: "challenge", factorId: verified.id });

    // A set-up that was never finished would block a new one with the same name.
    for (const factor of factors.data.all) {
      if (factor.factor_type === "totp" && factor.status !== "verified") {
        await supabase.auth.mfa.unenroll({ factorId: factor.id });
      }
    }
    const enrolled = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: "Dekki admin" });
    if (enrolled.error) return setState({ kind: "error", message: enrolled.error.message });
    setState({
      kind: "enroll",
      factorId: enrolled.data.id,
      qr: enrolled.data.totp.qr_code,
      secret: enrolled.data.totp.secret,
    });
  }, []);

  // Once per mount: a second run (React's dev double effect) would start a
  // second set-up and cancel the first.
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void check();
  }, [check]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (state.kind !== "challenge" && state.kind !== "enroll") return;
    setBusy(true);
    setError(null);
    const { error: verifyError } = await createClient().auth.mfa.challengeAndVerify({
      factorId: state.factorId,
      code: code.replace(/\s+/g, ""),
    });
    setBusy(false);
    if (verifyError) {
      setError("That code didn't work. Codes change every 30 seconds; try the current one.");
      return;
    }
    setCode("");
    setState({ kind: "ready" });
  }

  if (state.kind === "ready") return <>{children}</>;

  return (
    <div className="dh-admin-gate">
      <div className="dh-admin-gate__card">
        <h1 className="dh-title">Admin</h1>
        {state.kind === "checking" ? <p className="dh-admin-quiet">Checking your sign-in…</p> : null}
        {state.kind === "error" ? (
          <>
            <p className="dh-admin-error">{state.message}</p>
            <button type="button" className="btn btn-secondary btn-sm" onClick={() => void check()}>
              Try again
            </button>
          </>
        ) : null}
        {state.kind === "enroll" ? (
          <>
            <p>
              Admin tools need a code from an authenticator app (1Password, Google Authenticator, Authy). Scan
              this once to set it up.
            </p>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img className="dh-admin-gate__qr" src={state.qr} alt="QR code for your authenticator app" />
            <p className="dh-admin-quiet">
              Or enter this key: <code className="dh-admin-gate__secret">{state.secret}</code>
            </p>
            <p className="dh-admin-quiet">Finishing set-up signs you out on your other devices, once.</p>
          </>
        ) : null}
        {state.kind === "challenge" ? <p>Enter the code from your authenticator app.</p> : null}
        {state.kind === "enroll" || state.kind === "challenge" ? (
          <form className="dh-admin-gate__form" onSubmit={submit}>
            <input
              className="input"
              inputMode="numeric"
              autoComplete="one-time-code"
              autoFocus
              placeholder="6-digit code"
              aria-label="Authenticator code"
              value={code}
              onChange={(e) => setCode(e.target.value)}
              maxLength={8}
            />
            <button type="submit" className="btn btn-primary" disabled={busy || code.replace(/\s+/g, "").length < 6}>
              {busy ? "Checking…" : "Continue"}
            </button>
          </form>
        ) : null}
        {error ? <p className="dh-admin-error">{error}</p> : null}
      </div>
    </div>
  );
}
