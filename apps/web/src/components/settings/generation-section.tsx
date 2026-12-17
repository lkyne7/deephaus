"use client";

import { useCallback, useState } from "react";
import useSWR from "swr";
import { apiFetch } from "@/lib/api/fetch";
import { SettingsLoadingState } from "@/components/settings/settings-shell";
import { GenerationPreferencesSections } from "@/components/settings/generation-preferences-sections";

export const GENERATION_STYLE_KEY = "/api/generation-style";

export type LearnedStyleDto = {
  enabled: boolean;
  learner: string[];
  decks: Array<{ projectId: string; name: string; guidance: string[] }>;
  signalCount: number;
};

/** The line under "What Dekki has learned" when there is nothing to list yet. */
export function emptyLearnedCopy(data: Pick<LearnedStyleDto, "enabled" | "signalCount">): string {
  if (!data.enabled) return "Nothing is being learned while this is off.";
  if (data.signalCount === 0) {
    return "Nothing yet. Edit or delete a few generated cards, or rate the Create assistant's replies, and Dekki will pick up how you like them.";
  }
  return "Dekki has seen some of your changes. What it learned from them shows here after your next generation.";
}

async function send(method: "PATCH" | "DELETE", body?: unknown): Promise<LearnedStyleDto> {
  const response = await apiFetch(GENERATION_STYLE_KEY, {
    method,
    headers: body ? { "content-type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const payload = (await response.json().catch(() => null)) as (LearnedStyleDto & { error?: string }) | null;
  if (!response.ok || !payload) throw new Error(payload?.error ?? "Something went wrong");
  return payload;
}

/** Settings → Card generation: exam and region, new deck defaults, and adaptive generation. */
export function GenerationSection() {
  const { data, error, mutate } = useSWR<LearnedStyleDto>(GENERATION_STYLE_KEY);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);

  const run = useCallback(async (work: () => Promise<void>) => {
    setBusy(true);
    setNotice(null);
    try {
      await work();
    } catch (caught) {
      setNotice(caught instanceof Error ? caught.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  }, []);

  if (error && !data) {
    return (
      <>
        <GenerationPreferencesSections />
        <p className="dhs-muted">Adaptive generation could not be loaded. Reload to try again.</p>
      </>
    );
  }
  if (!data) {
    return (
      <>
        <GenerationPreferencesSections />
        <SettingsLoadingState label="Loading adaptive generation…" />
      </>
    );
  }

  const toggle = () =>
    run(async () => {
      const enabled = !data.enabled;
      await mutate(send("PATCH", { enabled }), {
        optimisticData: { ...data, enabled },
        rollbackOnError: true,
        revalidate: false,
      });
    });

  const reset = () =>
    run(async () => {
      await mutate(send("DELETE"), { revalidate: false });
      setConfirmingReset(false);
      setNotice("Cleared. Dekki will start learning again from your next edits.");
    });

  const hasLearned = data.learner.length > 0 || data.decks.length > 0;

  return (
    <>
      <GenerationPreferencesSections />
      <section className="dhs-sec">
        <h2>Adaptive generation</h2>
        <div className="dhs-row">
          <div className="dhs-row__main">
            <div className="dhs-row__title">Learn how I like my cards</div>
            <p className="dhs-muted">
              Dekki notices how you change the cards it writes: the cloze deletions you add or
              remove, the answers you shorten, the cards you delete, and the replies you rate with a
              thumbs up or down in Create. It also looks at the cards already in each deck. New
              cards are then written the same way.
            </p>
          </div>
          <button
            type="button"
            className="dh-toggle"
            role="switch"
            aria-checked={data.enabled}
            aria-label="Learn how I like my cards"
            disabled={busy}
            onClick={() => void toggle()}
          />
        </div>
        <p className="dhs-help">
          The settings and instructions you choose for a run always come first. Turning this off
          stops Dekki learning from your edits and ratings and stops it using what it has learned.
        </p>
      </section>

      <section className="dhs-sec">
        <h2>What Dekki has learned</h2>
        {hasLearned ? (
          <>
            {data.learner.length > 0 ? (
              <div className="dhs-learned">
                <h3>Across your decks</h3>
                <ul>
                  {data.learner.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            {data.decks.map((deck) => (
              <div className="dhs-learned" key={deck.projectId}>
                <h3>{deck.name}</h3>
                <ul>
                  {deck.guidance.map((line) => (
                    <li key={line}>{line}</li>
                  ))}
                </ul>
              </div>
            ))}
            {!data.enabled ? (
              <p className="dhs-help">Not in use while adaptive generation is off.</p>
            ) : null}
          </>
        ) : (
          <p className="dhs-muted">{emptyLearnedCopy(data)}</p>
        )}

        {hasLearned || data.signalCount > 0 ? (
          confirmingReset ? (
            <div className="dhs-confirm">
              <p>
                This forgets everything Dekki has learned about your cards, in every deck. Your
                cards are not changed.
              </p>
              <div className="dhs-inline">
                <button type="button" className="btn btn-danger btn-sm" disabled={busy} onClick={() => void reset()}>
                  {busy ? "Clearing…" : "Clear what was learned"}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busy}
                  onClick={() => setConfirmingReset(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="dhs-form-foot">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={busy}
                onClick={() => setConfirmingReset(true)}
              >
                Clear what was learned
              </button>
            </div>
          )
        ) : null}
        {notice ? (
          <p className="dhs-help" role="status">
            {notice}
          </p>
        ) : null}
      </section>
    </>
  );
}
