import { useEffect, useRef, useState } from "react";
import { useAuth } from "@/lib/auth-context";
import { needsSignIn, signInDueAt } from "@/lib/sync-status";
import { useOnline } from "@/lib/use-online";

/**
 * True when the user really has to sign in again to sync: online, and the
 * session has no token or its token has stayed expired past the grace period.
 * Offline it is always false. The token renews by itself on reconnect.
 */
export function useNeedsSignIn(): boolean {
  const { session } = useAuth();
  const online = useOnline();
  const [now, setNow] = useState(Date.now());
  // When this device last came online (or the app started), so a token that
  // expired offline gets the grace period to renew after reconnecting.
  const onlineSince = useRef(Date.now());
  const wasOnline = useRef(online);
  if (online && !wasOnline.current) onlineSince.current = Date.now();
  wasOnline.current = online;

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  const input = {
    online,
    accessToken: session?.access_token,
    expiresAtMs: (session?.expires_at ?? 0) * 1000,
    onlineSinceMs: onlineSince.current,
    now,
  };
  // Look again exactly when the grace period ends, not at the next tick.
  const dueAt = session ? signInDueAt(input) : null;
  useEffect(() => {
    if (dueAt == null) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, dueAt - Date.now()) + 50);
    return () => clearTimeout(timer);
  }, [dueAt]);

  return Boolean(session) && needsSignIn(input);
}
