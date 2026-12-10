"use client";

import {
  feedbackKindLabel,
  feedbackStatusLabel,
  ideaStatusLabel,
  ideaTakesVotes,
  isFeedbackKind,
  withIdeaVote,
  type FeatureIdea,
  type FeedbackItem,
  type FeedbackKind,
} from "@deephaus/shared";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import useSWR from "swr";
import { FeedbackListSkeleton, Screenshots, StatusPill } from "@/components/feedback/feedback-parts";
import { SendFeedbackDialog } from "@/components/feedback/send-feedback-dialog";
import { OfflineNotice } from "@/components/offline-gate";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { handleListKeyDown } from "@/components/workbench/list-keyboard";
import { ErrorToast } from "@/components/workbench/toast";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { swrFetcher } from "@/lib/client-cache/fetcher";
import { countLabel } from "@/lib/community/labels";
import { feedbackKeys, setIdeaVote, type IdeaList, type MyFeedback } from "@/lib/feedback/client";
import { useOnline } from "@/lib/offline/use-online";
import "@/components/workbench/workbench.css";
import "@/components/community/community.css";
import "./feedback.css";

type Tab = "ideas" | "yours";
type IdeaFilter = "all" | "planned" | "in_progress" | "done";

const IDEA_FILTERS: Array<{ key: IdeaFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "planned", label: "Planned" },
  { key: "in_progress", label: "In progress" },
  { key: "done", label: "Done" },
];

const NO_IDEAS: FeatureIdea[] = [];
const NO_ITEMS: FeedbackItem[] = [];

function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

/**
 * Feedback: the ideas the team has made public, to vote on, and what this
 * person has sent with the team's replies.
 *
 * `?tab=yours`, `?item=` and `?idea=` open on a list or a row (inbox links);
 * `?new=bug` opens the form.
 */
export function FeedbackView() {
  const params = useSearchParams();
  const wantedItem = params.get("item");
  const wantedIdea = params.get("idea");
  // The address holds the section, so a link to the other one always works.
  const tab: Tab = params.get("tab") === "yours" || wantedItem ? "yours" : "ideas";
  const wantedKind = params.get("new");

  const [writing, setWriting] = useState<FeedbackKind | null>(isFeedbackKind(wantedKind) ? wantedKind : null);
  // Kept after the dialog closes, so reopening it finds the same draft.
  const [kind, setKind] = useState<FeedbackKind>(writing ?? "feature");

  function setTab(next: Tab) {
    // Not the router's own state: Next.js only follows the address when it is left out.
    window.history.replaceState(null, "", next === "yours" ? "/feedback?tab=yours" : "/feedback");
  }

  function write(next: FeedbackKind) {
    setKind(next);
    setWriting(next);
  }

  const head = (
    <div className="dh-bench-head dh-fb-head">
      <h1 className="dh-title">Feedback</h1>
      <div className="dh-seg" role="group" aria-label="Feedback sections">
        <button type="button" aria-pressed={tab === "ideas"} onClick={() => setTab("ideas")}>
          Ideas
        </button>
        <button type="button" aria-pressed={tab === "yours"} onClick={() => setTab("yours")}>
          Yours
        </button>
      </div>
      <span className="dh-spacer" />
      <button type="button" className="btn btn-primary" onClick={() => write(tab === "ideas" ? "feature" : "bug")}>
        Send feedback
      </button>
    </div>
  );

  return (
    <>
      {tab === "ideas" ? (
        <Ideas head={head} wanted={wantedIdea} onRequest={() => write("feature")} />
      ) : (
        <Yours head={head} wanted={wantedItem} onWrite={() => write("bug")} />
      )}
      <SendFeedbackDialog open={writing !== null} initialKind={kind} onClose={() => setWriting(null)} />
    </>
  );
}

/** The list and panel both sections share. */
function Bench<T extends { id: string }>({
  head,
  filters,
  label,
  items,
  wanted,
  state,
  renderRow,
  renderPanel,
}: {
  head: ReactNode;
  filters?: ReactNode;
  label: string;
  items: T[];
  /** The row a link asked for. */
  wanted: string | null;
  /** Shown in place of the rows: loading, failed or empty. */
  state: ReactNode | null;
  renderRow: (item: T) => ReactNode;
  renderPanel: (item: T) => ReactNode;
}) {
  const benchPanel = useBenchPanel("feedback");
  const listRef = useRef<HTMLDivElement>(null);
  const applied = useRef<string | null>(null);
  const { focusedId, focused, focusOnly, moveFocus } = useListSelection(items);

  useEffect(() => {
    if (!wanted || applied.current === wanted) return;
    if (focusOnly(wanted)) applied.current = wanted;
  }, [wanted, focusOnly]);

  useEffect(() => {
    if (focusedId) listRef.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: "nearest" });
  }, [focusedId]);

  return (
    <BenchPanelProvider value={benchPanel}>
      <div className="dh-bench" {...benchPanel.benchProps}>
        <BenchResizer panel={benchPanel} />
        <div className="dh-bench-main">
          <div className="dh-bench-top">
            {head}
            {filters}
          </div>
          <div
            ref={listRef}
            className="dh-bench-list"
            role="list"
            aria-label={label}
            tabIndex={0}
            onKeyDown={(event) =>
              handleListKeyDown(event, {
                moveFocus,
                toggleFocused: () => undefined,
                selectAll: () => undefined,
                clearSelection: () => undefined,
                hasSelection: false,
                homeEnd: true,
              })
            }
          >
            {state ??
              items.map((item) => (
                <div
                  key={item.id}
                  role="listitem"
                  aria-current={item.id === focusedId ? "true" : undefined}
                  className={`dh-bench-row dh-community-row${item.id === focusedId ? " is-selected" : ""}`}
                  onClick={() => {
                    benchPanel.show();
                    focusOnly(item.id);
                  }}
                >
                  {renderRow(item)}
                </div>
              ))}
          </div>
        </div>
        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Details">
          {focused && !state ? (
            renderPanel(focused)
          ) : (
            <div className="dh-bench-panel__empty">
              <span>Nothing selected</span>
              <BenchPanelClose corner />
            </div>
          )}
        </aside>
      </div>
    </BenchPanelProvider>
  );
}

function VoteButton({ idea, onVote }: { idea: FeatureIdea; onVote: (idea: FeatureIdea) => void }) {
  return (
    <button
      type="button"
      className="dh-fb-vote"
      aria-pressed={idea.voted}
      aria-label={`${idea.voted ? "Remove your vote for" : "Vote for"} ${idea.title}. ${countLabel(idea.votes, "vote")}`}
      disabled={!ideaTakesVotes(idea.status)}
      onClick={(event) => {
        event.stopPropagation();
        onVote(idea);
      }}
    >
      <i className="ri-arrow-up-s-line" aria-hidden />
      {idea.votes.toLocaleString("en-US")}
    </button>
  );
}

function Ideas({ head, wanted, onRequest }: { head: ReactNode; wanted: string | null; onRequest: () => void }) {
  const online = useOnline();
  const { data, error, mutate } = useSWR<IdeaList>(feedbackKeys.ideas, swrFetcher);
  const [filter, setFilter] = useState<IdeaFilter>("all");
  const [voteError, setVoteError] = useState<string | null>(null);
  // Ideas whose vote is being saved: a second click waits for the first.
  const saving = useRef(new Set<string>());
  const all = data?.ideas ?? NO_IDEAS;
  const ideas = useMemo(() => (filter === "all" ? all : all.filter((idea) => idea.status === filter)), [all, filter]);

  async function vote(idea: FeatureIdea) {
    if (saving.current.has(idea.id)) return;
    saving.current.add(idea.id);
    const next = !idea.voted;
    setVoteError(null);
    // Rows keep their places while voting; the next load sorts them again.
    const apply = (voted: boolean) =>
      mutate((current) => (current ? { ideas: withIdeaVote(current.ideas, idea.id, voted) } : current), { revalidate: false });
    void apply(next);
    try {
      await setIdeaVote(idea.id, next);
    } catch (err) {
      void apply(!next);
      setVoteError(err instanceof Error ? err.message : "Couldn't save your vote.");
    } finally {
      saving.current.delete(idea.id);
    }
  }

  const state =
    !data && !online ? (
      <OfflineNotice feature="Feedback" />
    ) : !data && error ? (
      <LoadErrorState label="ideas" onRetry={() => void mutate()} />
    ) : !data ? (
      <FeedbackListSkeleton label="Loading ideas" />
    ) : ideas.length === 0 ? (
      <div className="dh-empty">
        <h2>{all.length === 0 ? "No ideas to vote on yet" : "Nothing here yet"}</h2>
        <p>
          {all.length === 0
            ? "Tell us what you'd like Dekki to do. Ideas we're considering are listed here for everyone to vote on."
            : "No ideas have this status."}
        </p>
        {all.length === 0 ? (
          <button type="button" className="btn btn-secondary" onClick={onRequest}>
            Request a feature
          </button>
        ) : null}
      </div>
    ) : null;

  return (
    <>
      <Bench
        head={head}
        label="Ideas"
        items={ideas}
        wanted={wanted}
        state={state}
        filters={
          <div className="dh-bench-filters">
            {IDEA_FILTERS.map((option) => (
              <button
                key={option.key}
                type="button"
                className="dh-filter"
                aria-pressed={filter === option.key}
                onClick={() => setFilter(option.key)}
              >
                {option.label}
              </button>
            ))}
            <span className="dh-spacer" />
            {data ? <span className="dh-bench-count">{countLabel(ideas.length, "idea")}</span> : null}
          </div>
        }
        renderRow={(idea) => (
          <>
            <VoteButton idea={idea} onVote={(target) => void vote(target)} />
            <div className="dh-bench-row__body">
              <div className="dh-community-row__title">{idea.title}</div>
              {idea.description ? <div className="dh-community-row__desc">{idea.description}</div> : null}
            </div>
            <StatusPill status={idea.status} label={ideaStatusLabel(idea.status)} />
          </>
        )}
        renderPanel={(idea) => (
          <>
            <div className="dh-panel__head dh-bench-panel__head">
              <b className="dh-bench-panel__title">Idea</b>
              <span className="dh-spacer" />
              <BenchPanelClose />
            </div>
            <div className="dh-panel__body dh-community-panel__body">
              <h2 className="dh-community-panel__title">{idea.title}</h2>
              <div className="dh-fb-meta">
                <StatusPill status={idea.status} label={ideaStatusLabel(idea.status)} />
                <span>{countLabel(idea.votes, "vote")}</span>
                <span>Added {dateLabel(idea.created_at)}</span>
              </div>
              {idea.description ? <p className="dh-fb-text">{idea.description}</p> : null}
            </div>
            <div className="dh-panel__foot dh-community-foot">
              <span className="dh-community-foot__note">
                {!ideaTakesVotes(idea.status)
                  ? "Voting has ended for this idea."
                  : idea.voted
                    ? "We'll tell you in your inbox when it's ready."
                    : "Votes help us decide what to build next."}
              </span>
              {ideaTakesVotes(idea.status) ? (
                <button
                  type="button"
                  className={`btn ${idea.voted ? "btn-secondary" : "btn-primary"}`}
                  onClick={() => void vote(idea)}
                >
                  {idea.voted ? "Remove vote" : "Vote"}
                </button>
              ) : null}
            </div>
          </>
        )}
      />
      <ErrorToast message={voteError} onDismiss={() => setVoteError(null)} />
    </>
  );
}

function Yours({ head, wanted, onWrite }: { head: ReactNode; wanted: string | null; onWrite: () => void }) {
  const online = useOnline();
  const { data, error, mutate } = useSWR<MyFeedback>(feedbackKeys.mine, swrFetcher);
  const items = data?.items ?? NO_ITEMS;
  const state =
    !data && !online ? (
      <OfflineNotice feature="Feedback" />
    ) : !data && error ? (
      <LoadErrorState label="your feedback" onRetry={() => void mutate()} />
    ) : !data ? (
      <FeedbackListSkeleton label="Loading your feedback" />
    ) : items.length === 0 ? (
      <div className="dh-empty">
        <h2>You haven&apos;t sent anything yet</h2>
        <p>Bug reports, requests and feedback you send are listed here with our replies.</p>
        <button type="button" className="btn btn-secondary" onClick={onWrite}>
          Send feedback
        </button>
      </div>
    ) : null;

  return (
    <Bench
      head={head}
      label="Your feedback"
      items={items}
      wanted={wanted}
      state={state}
      renderRow={(item) => (
        <>
          <div className="dh-bench-row__body">
            <div className="dh-community-row__title">{item.message}</div>
            <div className="dh-community-row__meta">
              {[feedbackKindLabel(item.kind), dateLabel(item.created_at), item.reply ? "Replied" : null]
                .filter(Boolean)
                .join(" · ")}
            </div>
          </div>
          <StatusPill status={item.status} label={feedbackStatusLabel(item.status, item.kind)} />
        </>
      )}
      renderPanel={(item) => (
        <>
          <div className="dh-panel__head dh-bench-panel__head">
            <b className="dh-bench-panel__title">{feedbackKindLabel(item.kind)}</b>
            <span className="dh-spacer" />
            <BenchPanelClose />
          </div>
          <div className="dh-panel__body dh-community-panel__body">
            <div className="dh-fb-meta">
              <StatusPill status={item.status} label={feedbackStatusLabel(item.status, item.kind)} />
              <span>Sent {dateLabel(item.created_at)}</span>
            </div>
            <p className="dh-fb-text">{item.message}</p>
            <Screenshots urls={item.screenshots} />
            {item.reply ? (
              <section className="dh-fb-reply">
                <h3>Dekki team{item.replied_at ? ` · ${dateLabel(item.replied_at)}` : ""}</h3>
                <p className="dh-fb-text">{item.reply}</p>
              </section>
            ) : null}
            {item.idea ? (
              <p className="dh-fb-hint">
                Your request is part of an idea people can vote on:{" "}
                <Link href={`/feedback?idea=${item.idea.id}`}>{item.idea.title}</Link>
              </p>
            ) : null}
          </div>
        </>
      )}
    />
  );
}
