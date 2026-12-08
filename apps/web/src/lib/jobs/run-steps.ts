import { timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { processGenerationJob } from "@/lib/jobs/processor";
import type { GenerationRunState } from "@/lib/jobs/run-state";
import { createServiceClient } from "@/lib/supabase/server";

/** Where a run asks for its next step. */
export const CONTINUE_PATH = "/api/internal/generation/continue";

export type StepOptions = { chunkIndices?: number[]; scopeText?: string };

type Env = Record<string, string | undefined>;

/** Whether a request carries the secret the app's own services share. */
export function internalRequestAuthorized(request: Request, env: Env = process.env): boolean {
  const configured = env.EXTRACTION_WORKER_SECRET;
  const supplied = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "");
  if (!configured || !supplied) return false;
  const expected = Buffer.from(configured);
  const actual = Buffer.from(supplied);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

function originOf(value: string | undefined): string | null {
  const text = value?.trim();
  if (!text) return null;
  try {
    return new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`).origin;
  } catch {
    return null;
  }
}

/**
 * The app's own address, for the call that hands a run to its next step. That
 * call carries the internal secret, so the address only ever comes from the
 * server's configuration: the host a request names is used when it is one of
 * the configured ones, and never otherwise.
 */
export function selfOrigin(requestHost: string | null | undefined, env: Env = process.env): string | null {
  const configured = [
    originOf(env.APP_BASE_URL),
    originOf(env.NEXT_PUBLIC_APP_URL),
    originOf(env.VERCEL_PROJECT_PRODUCTION_URL),
    originOf(env.VERCEL_BRANCH_URL),
    originOf(env.VERCEL_URL),
  ].filter((origin): origin is string => origin !== null);
  const host = requestHost?.trim().toLowerCase();
  const match = host ? configured.find((origin) => bareHost(new URL(origin).host) === bareHost(host)) : undefined;
  // The same site with or without "www." is still the app; asking the one the
  // request came in on avoids a redirect, which would drop the secret.
  if (match && host) return `${new URL(match).protocol}//${host}`;
  return configured[0] ?? null;
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

/** Where a redirect leads, when that is the same site (its "www." form, say) over a safe connection. */
function sameSiteRedirect(from: string, location: string | null): string | null {
  if (!location) return null;
  try {
    const source = new URL(from);
    const target = new URL(location, source);
    if (target.protocol !== source.protocol && target.protocol !== "https:") return null;
    return bareHost(target.host) === bareHost(source.host) ? target.toString() : null;
  } catch {
    return null;
  }
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * How a hand-off went: `handed` when a fresh server call took the next step,
 * `unavailable` when there is nobody to ask (a local or test run), `failed`
 * when the app could not be reached or turned the step down.
 */
export type HandOffResult = "handed" | "unavailable" | "failed";

/** How long a step keeps trying to reach the next server call before it gives up. */
const HAND_OFF_WINDOW_MS = 40_000;

function describeFailure(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const cause = (error as Error & { cause?: unknown }).cause;
  const code =
    cause && typeof cause === "object" && "code" in cause ? ` ${String((cause as { code: unknown }).code)}` : "";
  const reason = cause instanceof Error && cause.message !== error.message ? `: ${cause.message}` : "";
  return `${error.name}${code} ${error.message}${reason}`.trim();
}

/**
 * Ask a fresh server call to take a run's next step. A short outage or a
 * dropped connection is retried for up to 40 s, since a step that fails to
 * hand off can only close the run with what it has.
 */
export async function handOffGenerationStep(
  origin: string | null,
  jobId: string,
  options: StepOptions,
  state: GenerationRunState,
  deps: { fetcher?: typeof fetch; env?: Env; pauseMs?: number; windowMs?: number; now?: () => number } = {},
): Promise<HandOffResult> {
  const env = deps.env ?? process.env;
  const secret = env.EXTRACTION_WORKER_SECRET;
  if (!origin || !secret) return "unavailable";
  const fetcher = deps.fetcher ?? fetch;
  const now = deps.now ?? Date.now;
  const giveUpAt = now() + (deps.windowMs ?? HAND_OFF_WINDOW_MS);
  const basePause = deps.pauseMs ?? 500;
  let url = `${origin}${CONTINUE_PATH}`;
  let redirects = 0;
  for (let attempt = 1; ; attempt += 1) {
    let failure: string;
    try {
      const response = await fetcher(url, {
        method: "POST",
        // Followed by hand: a followed redirect would arrive without the secret.
        redirect: "manual",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
          // A protected deployment lets its own automation through with this.
          ...(env.VERCEL_AUTOMATION_BYPASS_SECRET
            ? { "x-vercel-protection-bypass": env.VERCEL_AUTOMATION_BYPASS_SECRET }
            : {}),
        },
        body: JSON.stringify({ job_id: jobId, chunk_indices: options.chunkIndices, state }),
        signal: AbortSignal.timeout(20_000),
      });
      if (response.ok) return "handed";
      if (response.status >= 300 && response.status < 400) {
        const next = sameSiteRedirect(url, response.headers.get("location"));
        if (!next || redirects >= 2) {
          console.warn(`[generation] job ${jobId}: next step was redirected away (${response.status})`);
          return "failed";
        }
        url = next;
        redirects += 1;
        continue;
      }
      // An answer that is a refusal will not change on a second try.
      if (response.status < 500 && response.status !== 429) {
        console.warn(`[generation] job ${jobId}: next step was refused (${response.status})`);
        return "failed";
      }
      failure = `HTTP ${response.status}`;
    } catch (error) {
      // No answer in time: the step may well have started, and starting it
      // again here would write the same sections twice.
      const name = error instanceof Error ? error.name : "";
      if (name === "TimeoutError" || name === "AbortError") return "handed";
      failure = describeFailure(error);
    }
    const pause = Math.min(basePause * 2 ** (attempt - 1), 8_000);
    if (now() + pause > giveUpAt) {
      console.warn(`[generation] job ${jobId}: next step could not be reached after ${attempt} tries (last: ${failure})`);
      return "failed";
    }
    console.warn(`[generation] job ${jobId}: next step not reached on try ${attempt} (${failure}); trying again`);
    await wait(pause);
  }
}

/**
 * Run a job step by step until it is finished. Each next step goes to a fresh
 * server call when there is one to ask, so no call outlives its time limit; a
 * local or test run simply does every step here. When the hand-off fails this
 * call has too little time left for another step, so it closes the run with
 * the cards written so far. True when the job ended in this call; false when
 * another server call is carrying it on.
 */
export async function runGenerationSteps(
  jobId: string,
  supabase: SupabaseClient,
  options: StepOptions,
  origin: string | null,
  resume?: GenerationRunState | null,
): Promise<boolean> {
  let state = await processGenerationJob(jobId, supabase, { ...options, resume });
  while (state) {
    const handOff = await handOffGenerationStep(origin, jobId, options, state);
    if (handOff === "handed") return false;
    state = await processGenerationJob(jobId, supabase, {
      ...options,
      resume: state,
      finish: handOff === "failed",
    });
  }
  return true;
}

/** The same for work that outlives its request: a crash marks the job failed. */
export async function runGenerationStepsInBackground(
  jobId: string,
  options: StepOptions,
  origin: string | null,
  resume?: GenerationRunState | null,
): Promise<boolean> {
  const service = createServiceClient();
  try {
    return await runGenerationSteps(jobId, service, options, origin, resume);
  } catch (err) {
    console.error("[generation after()] failed", err);
    await service
      .from("generation_jobs")
      .update({
        status: "failed",
        progress: 100,
        error: err instanceof Error ? err.message : "Generation failed",
        updated_at: new Date().toISOString(),
      })
      .eq("id", jobId);
    return true;
  }
}
