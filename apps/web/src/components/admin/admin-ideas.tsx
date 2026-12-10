"use client";

import {
  FEEDBACK_STATUSES,
  ideaStatusLabel,
  MAX_IDEA_DESCRIPTION_CHARS,
  MAX_IDEA_TITLE_CHARS,
  type FeedbackStatus,
} from "@deephaus/shared";
import { useRef, useState } from "react";
import useSWR from "swr";
import {
  AdminHead,
  AdminListSkeleton,
  errorText,
  Facts,
  fullDate,
  PanelSection,
  type AdminTab,
} from "@/components/admin/admin-parts";
import { StatusPill } from "@/components/feedback/feedback-parts";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { ConfirmDialog } from "@/components/workbench/confirm-dialog";
import { handleListKeyDown } from "@/components/workbench/list-keyboard";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { adminFetch, type AdminIdea } from "@/lib/admin/client";
import { countLabel } from "@/lib/community/labels";

const NO_IDEAS: AdminIdea[] = [];

/** The public Ideas list, as the team edits it. */
export function AdminIdeas({ onTab }: { onTab: (tab: AdminTab) => void }) {
  const benchPanel = useBenchPanel("admin");
  const listRef = useRef<HTMLDivElement>(null);
  const { data, error, mutate } = useSWR<{ ideas: AdminIdea[] }>("/api/admin/ideas", adminFetch);
  const [adding, setAdding] = useState(false);
  const ideas = data?.ideas ?? NO_IDEAS;
  const { focusedId, focused, focusOnly, setFocusedId, moveFocus } = useListSelection(ideas);

  return (
    <BenchPanelProvider value={benchPanel}>
      <div className="dh-bench dh-admin" {...benchPanel.benchProps}>
        <BenchResizer panel={benchPanel} />
        <div className="dh-bench-main">
          <div className="dh-bench-top">
            <AdminHead tab="ideas" onTab={onTab} />
            <div className="dh-bench-filters">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => {
                  setAdding(true);
                  benchPanel.show();
                }}
              >
                New idea
              </button>
              <span className="dh-spacer" />
              {data ? <span className="dh-bench-count">{countLabel(ideas.length, "idea")}</span> : null}
            </div>
          </div>
          <div
            ref={listRef}
            className="dh-bench-list"
            role="list"
            aria-label="Ideas"
            tabIndex={0}
            onKeyDown={(e) =>
              handleListKeyDown(e, {
                moveFocus: (delta) => {
                  setAdding(false);
                  moveFocus(delta);
                },
                toggleFocused: () => undefined,
                selectAll: () => undefined,
                clearSelection: () => undefined,
                hasSelection: false,
                homeEnd: true,
              })
            }
          >
            {!data && error ? (
              <LoadErrorState label="ideas" onRetry={() => void mutate()} />
            ) : !data ? (
              <AdminListSkeleton label="Loading ideas" />
            ) : ideas.length === 0 ? (
              <div className="dh-empty">
                <h2>No public ideas yet</h2>
                <p>Publish one here or from a request in Feedback. Everyone can then vote on it.</p>
              </div>
            ) : (
              ideas.map((idea) => {
                const selected = !adding && idea.id === focusedId;
                return (
                  <div
                    key={idea.id}
                    role="listitem"
                    aria-current={selected ? "true" : undefined}
                    className={`dh-bench-row dh-community-row${selected ? " is-selected" : ""}`}
                    onClick={() => {
                      setAdding(false);
                      benchPanel.show();
                      focusOnly(idea.id);
                    }}
                  >
                    <div className="dh-bench-row__body">
                      <div className="dh-community-row__title">{idea.title}</div>
                      <div className="dh-community-row__meta">
                        {countLabel(idea.votes, "vote")} · {countLabel(idea.requests, "request")}
                      </div>
                    </div>
                    <StatusPill status={idea.status} label={ideaStatusLabel(idea.status)} />
                  </div>
                );
              })
            )}
          </div>
        </div>
        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected idea">
          {adding ? (
            <IdeaPanel
              key="new"
              idea={null}
              onSaved={async (id) => {
                await mutate();
                setAdding(false);
                if (id) setFocusedId(id);
              }}
              onCancel={() => setAdding(false)}
            />
          ) : focused ? (
            <IdeaPanel key={focused.id} idea={focused} onSaved={async () => void (await mutate())} />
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

function IdeaPanel({
  idea,
  onSaved,
  onCancel,
}: {
  /** Null while writing a new one. */
  idea: AdminIdea | null;
  onSaved: (id?: string) => Promise<void>;
  onCancel?: () => void;
}) {
  const [title, setTitle] = useState(idea?.title ?? "");
  const [description, setDescription] = useState(idea?.description ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const changed = title.trim() !== (idea?.title ?? "") || description.trim() !== (idea?.description ?? "");

  async function send(init: RequestInit) {
    setBusy(true);
    setError(null);
    try {
      const { id } = await adminFetch<{ id?: string }>(idea ? `/api/admin/ideas/${idea.id}` : "/api/admin/ideas", init);
      setConfirming(false);
      await onSaved(id);
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">{idea ? "Idea" : "New idea"}</b>
        <span className="dh-spacer" />
        <BenchPanelClose />
      </div>
      <form
        className="dh-admin-form"
        onSubmit={(event) => {
          event.preventDefault();
          void send({
            method: idea ? "PATCH" : "POST",
            body: JSON.stringify({ title: title.trim(), description: description.trim() }),
          });
        }}
      >
        <div className="dh-panel__body dh-community-panel__body">
          <label className="field">
            <span className="field-label">Title</span>
            <input
              className="input"
              value={title}
              maxLength={MAX_IDEA_TITLE_CHARS}
              onChange={(event) => setTitle(event.target.value)}
              autoFocus={!idea}
            />
          </label>
          <label className="field">
            <span className="field-label">Description</span>
            <textarea
              className="textarea"
              value={description}
              maxLength={MAX_IDEA_DESCRIPTION_CHARS}
              onChange={(event) => setDescription(event.target.value)}
            />
          </label>
          {idea ? (
            <>
              <PanelSection label="Status">
                <UntitledMenuSelect
                  value={idea.status}
                  options={FEEDBACK_STATUSES.map((value) => ({ value, label: ideaStatusLabel(value) }))}
                  onChange={(value) => {
                    if (value === idea.status) return;
                    void send({ method: "PATCH", body: JSON.stringify({ status: value as FeedbackStatus }) });
                  }}
                  disabled={busy}
                  aria-label="Status"
                  menuWidth={200}
                />
                <p className="dh-fb-hint dh-admin-more">
                  People who asked for it are told about a new status. Everyone who voted is told when it&apos;s done.
                </p>
              </PanelSection>
              <PanelSection label="Details">
                <Facts
                  rows={[
                    ["Votes", idea.votes.toLocaleString("en-US")],
                    ["Requests", idea.requests.toLocaleString("en-US")],
                    ["Published", fullDate(idea.created_at)],
                  ]}
                />
              </PanelSection>
            </>
          ) : null}
          {error && !confirming ? (
            <p className="dh-admin-error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
        <div className="dh-panel__foot dh-community-foot">
          {idea ? (
            <button
              type="button"
              className="btn btn-ghost dh-bench-danger"
              disabled={busy}
              onClick={() => {
                setError(null);
                setConfirming(true);
              }}
            >
              Delete
            </button>
          ) : (
            <button type="button" className="btn btn-ghost" disabled={busy} onClick={onCancel}>
              Cancel
            </button>
          )}
          <span className="dh-spacer" />
          <button type="submit" className="btn btn-primary" disabled={busy || !title.trim() || !changed}>
            {idea ? "Save" : "Publish"}
          </button>
        </div>
      </form>
      {idea ? (
        <ConfirmDialog
          open={confirming}
          title={`Delete “${idea.title}”?`}
          confirmLabel="Delete"
          danger
          busy={busy}
          error={error}
          onConfirm={() => void send({ method: "DELETE" })}
          onCancel={() => setConfirming(false)}
        >
          {idea.votes > 0 ? `Its ${countLabel(idea.votes, "vote")} will be deleted too. ` : ""}
          The requests behind it stay in Feedback. This can&apos;t be undone.
        </ConfirmDialog>
      ) : null}
    </>
  );
}
