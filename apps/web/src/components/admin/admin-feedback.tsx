"use client";

import {
  FEEDBACK_KINDS,
  FEEDBACK_STATUSES,
  feedbackKindLabel,
  feedbackStatusLabel,
  MAX_FEEDBACK_CHARS,
  MAX_IDEA_DESCRIPTION_CHARS,
  MAX_IDEA_TITLE_CHARS,
  type FeedbackKind,
  type FeedbackStatus,
} from "@deephaus/shared";
import { useEffect, useRef, useState } from "react";
import useSWR, { mutate as mutateGlobal } from "swr";
import {
  AdminHead,
  AdminListSkeleton,
  agoLabel,
  errorText,
  Facts,
  fullDate,
  PanelSection,
  type AdminTab,
} from "@/components/admin/admin-parts";
import { Screenshots, StatusPill } from "@/components/feedback/feedback-parts";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { handleListKeyDown, useSlashToSearch } from "@/components/workbench/list-keyboard";
import { useCollapsingHead } from "@/components/workbench/use-collapsing-head";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { useSettled } from "@/components/workbench/use-settled";
import { adminFetch, type AdminFeedbackDetail, type AdminFeedbackRow, type AdminIdea } from "@/lib/admin/client";
import { countLabel } from "@/lib/community/labels";
import { feedbackMailto, isAppleRelay } from "@/lib/feedback/email";

type StatusFilter = "active" | "done" | "closed" | "all";

const STATUS_FILTERS: Array<{ key: StatusFilter; label: string }> = [
  { key: "active", label: "To do" },
  { key: "done", label: "Done" },
  { key: "closed", label: "Closed" },
  { key: "all", label: "All" },
];

const SURFACE_LABELS: Record<AdminFeedbackRow["surface"], string> = {
  web: "Web",
  desktop: "Desktop app",
  ios: "iPhone app",
  android: "Android app",
};

const NO_ROWS: AdminFeedbackRow[] = [];

/** Bug reports, requests and feedback people sent, to answer and move along. */
export function AdminFeedback({ onTab, openId }: { onTab: (tab: AdminTab) => void; openId: string | null }) {
  const benchPanel = useBenchPanel("admin");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headCollapsed = useCollapsingHead(listRef);
  useSlashToSearch(searchRef);

  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<StatusFilter>("active");
  const [kind, setKind] = useState<FeedbackKind | "">("");
  // The report a link asked for. It opens whether or not the filters list it.
  const [linkedId, setLinkedId] = useState<string | null>(openId);
  useEffect(() => setLinkedId(openId), [openId]);

  const q = useSettled(query.trim(), 250);
  const { data, error, mutate } = useSWR<{ items: AdminFeedbackRow[]; total: number }>(
    `/api/admin/feedback?status=${status}&kind=${kind}&q=${encodeURIComponent(q)}`,
    adminFetch,
    { keepPreviousData: true },
  );
  const rows = data?.items ?? NO_ROWS;
  const { focusedId, focusOnly, moveFocus } = useListSelection(rows);
  const shownId = linkedId ?? focusedId;

  return (
    <BenchPanelProvider value={benchPanel}>
      <div className="dh-bench dh-admin" {...benchPanel.benchProps}>
        <BenchResizer panel={benchPanel} />
        <div className="dh-bench-main">
          <div className="dh-bench-top" data-head={headCollapsed ? "collapsed" : "open"}>
            <AdminHead tab="feedback" onTab={onTab} />
            <label className="untitled-search dh-bench-search">
              <i className="ri-search-line" aria-hidden />
              <input
                ref={searchRef}
                type="search"
                className="untitled-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search feedback…"
                aria-label="Search feedback"
              />
              <kbd className="dh-kbd">/</kbd>
            </label>
            <div className="dh-bench-filters">
              {STATUS_FILTERS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="dh-filter"
                  aria-pressed={status === option.key}
                  onClick={() => setStatus(option.key)}
                >
                  {option.label}
                </button>
              ))}
              <div className="dh-bench-filter" data-active={kind ? true : undefined}>
                <UntitledMenuSelect
                  value={kind}
                  options={[
                    { value: "", label: "Any type" },
                    ...FEEDBACK_KINDS.map((option) => ({ value: option.value, label: option.short })),
                  ]}
                  onChange={(value) => setKind(value as FeedbackKind | "")}
                  aria-label="Type"
                  menuWidth={180}
                />
              </div>
              <span className="dh-spacer" />
              {data ? <span className="dh-bench-count">{countLabel(data.total, "item")}</span> : null}
            </div>
          </div>
          <div
            ref={listRef}
            className="dh-bench-list"
            role="list"
            aria-label="Feedback"
            tabIndex={0}
            onKeyDown={(e) =>
              handleListKeyDown(e, {
                moveFocus: (delta) => {
                  setLinkedId(null);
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
              <LoadErrorState label="feedback" onRetry={() => void mutate()} />
            ) : !data ? (
              <AdminListSkeleton label="Loading feedback" />
            ) : rows.length === 0 ? (
              <div className="dh-empty">
                <h2>{q || kind ? "Nothing matches" : "Nothing here"}</h2>
                <p>{q || kind ? "Try another search or filter." : "New feedback is listed here as it arrives."}</p>
              </div>
            ) : (
              rows.map((row) => (
                <div
                  key={row.id}
                  role="listitem"
                  aria-current={row.id === shownId ? "true" : undefined}
                  className={`dh-bench-row dh-community-row${row.id === shownId ? " is-selected" : ""}`}
                  onClick={() => {
                    setLinkedId(null);
                    benchPanel.show();
                    focusOnly(row.id);
                  }}
                >
                  <div className="dh-bench-row__body">
                    <div className="dh-community-row__title">{row.message}</div>
                    <div className="dh-community-row__meta">
                      {[
                        feedbackKindLabel(row.kind),
                        row.username ? `@${row.username}` : null,
                        SURFACE_LABELS[row.surface],
                        agoLabel(row.created_at),
                        row.replied_at ? "Replied" : null,
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </div>
                  </div>
                  <StatusPill status={row.status} label={feedbackStatusLabel(row.status, row.kind)} />
                </div>
              ))
            )}
          </div>
        </div>
        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected feedback">
          {shownId ? (
            <FeedbackPanel key={shownId} id={shownId} onChanged={() => void mutate()} />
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

function FeedbackPanel({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { data, error: loadError, mutate } = useSWR<{ item: AdminFeedbackDetail }>(
    `/api/admin/feedback/${id}`,
    adminFetch,
    // A half-written reply must not be disturbed, and screenshot links last an hour.
    { revalidateOnFocus: false },
  );
  const item = data?.item;
  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <b className="dh-bench-panel__title">{item ? feedbackKindLabel(item.kind) : "Feedback"}</b>
        <span className="dh-spacer" />
        <BenchPanelClose />
      </div>
      <div className="dh-panel__body dh-community-panel__body">
        {item ? (
          <FeedbackDetail
            item={item}
            onSaved={async () => {
              onChanged();
              await mutate();
            }}
          />
        ) : loadError ? (
          <LoadErrorState label="this feedback" onRetry={() => void mutate()} />
        ) : (
          <AdminListSkeleton label="Loading feedback" />
        )}
      </div>
    </>
  );
}

function FeedbackDetail({ item, onSaved }: { item: AdminFeedbackDetail; onSaved: () => Promise<void> }) {
  const [reply, setReply] = useState(item.reply ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const changed = reply.trim() !== (item.reply ?? "");

  /** Runs one change, then reloads the report and the list. */
  async function save(url: string, init: RequestInit): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(url, init);
      await onSaved();
      return true;
    } catch (e) {
      setError(errorText(e));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const patch = (body: Record<string, unknown>) =>
    save(`/api/admin/feedback/${item.id}`, { method: "PATCH", body: JSON.stringify(body) });

  return (
    <>
      <p className="dh-fb-text dh-admin-message">{item.message}</p>
      <Screenshots urls={item.screenshots} />

      <PanelSection label="Status">
        {item.idea ? (
          <p className="dh-fb-hint">
            {feedbackStatusLabel(item.status, item.kind)}. It follows the idea this is part of.
          </p>
        ) : (
          <UntitledMenuSelect
            value={item.status}
            options={FEEDBACK_STATUSES.map((value) => ({ value, label: feedbackStatusLabel(value, item.kind) }))}
            onChange={(value) => {
              if (value !== item.status) void patch({ status: value as FeedbackStatus });
            }}
            disabled={busy}
            aria-label="Status"
            menuWidth={200}
          />
        )}
      </PanelSection>

      <PanelSection label="Reply">
        <form
          className="dh-admin-fields"
          onSubmit={(event) => {
            event.preventDefault();
            void patch({ reply: reply.trim() });
          }}
        >
          <textarea
            className="textarea"
            value={reply}
            maxLength={MAX_FEEDBACK_CHARS}
            onChange={(event) => setReply(event.target.value)}
            placeholder="They'll see this in their inbox, from the Dekki team."
            aria-label="Reply"
            disabled={busy}
          />
          <div className="dh-admin-buttons">
            <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !changed}>
              {!item.reply ? "Send reply" : reply.trim() ? "Update reply" : "Remove reply"}
            </button>
            {item.email ? (
              <a
                className="btn btn-secondary btn-sm"
                href={feedbackMailto(item.email, item, fullDate(item.created_at))}
              >
                Email them
              </a>
            ) : null}
          </div>
          {item.email && isAppleRelay(item.email) ? (
            <p className="dh-fb-hint">Apple hides this person&apos;s address, so an email may not arrive. Reply here instead.</p>
          ) : null}
        </form>
      </PanelSection>

      <PanelSection label="Idea">
        <IdeaLink item={item} busy={busy} save={save} patch={patch} />
      </PanelSection>

      {error ? (
        <p className="dh-admin-error" role="alert">
          {error}
        </p>
      ) : null}

      <PanelSection label="Details">
        <Facts
          rows={[
            ["From", item.email ?? (item.username ? `@${item.username}` : null)],
            ["Sent", `${fullDate(item.created_at)} (${agoLabel(item.created_at)})`],
            ["App", SURFACE_LABELS[item.surface]],
            ["Page", item.context.page],
            ["Version", item.context.version],
            ["Device", item.context.device],
            ["Window", item.context.screen],
            ["User id", <code key="user">{item.user_id}</code>],
          ]}
        />
      </PanelSection>
    </>
  );
}

/** Make a request public, or file it under an idea that is public already. */
function IdeaLink({
  item,
  busy,
  save,
  patch,
}: {
  item: AdminFeedbackDetail;
  busy: boolean;
  save: (url: string, init: RequestInit) => Promise<boolean>;
  patch: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const { data } = useSWR<{ ideas: AdminIdea[] }>("/api/admin/ideas", adminFetch);
  const [writing, setWriting] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const refreshIdeas = () => void mutateGlobal("/api/admin/ideas");

  if (item.idea) {
    return (
      <div className="dh-admin-fields">
        <p className="dh-fb-text">{item.idea.title}</p>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          disabled={busy}
          onClick={async () => {
            if (await patch({ idea_id: null })) refreshIdeas();
          }}
        >
          Remove from idea
        </button>
      </div>
    );
  }

  if (writing) {
    return (
      <form
        className="dh-admin-fields"
        onSubmit={async (event) => {
          event.preventDefault();
          const body = JSON.stringify({ title: title.trim(), description: description.trim(), feedback_id: item.id });
          if (await save("/api/admin/ideas", { method: "POST", body })) refreshIdeas();
        }}
      >
        <input
          className="input"
          value={title}
          maxLength={MAX_IDEA_TITLE_CHARS}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="Title"
          aria-label="Idea title"
          autoFocus
        />
        <textarea
          className="textarea"
          value={description}
          maxLength={MAX_IDEA_DESCRIPTION_CHARS}
          onChange={(event) => setDescription(event.target.value)}
          placeholder="Description (optional)"
          aria-label="Idea description"
        />
        <p className="dh-fb-hint">Everyone sees this text. Leave out anything personal from the request.</p>
        <div className="dh-admin-buttons">
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !title.trim()}>
            Publish
          </button>
          <button type="button" className="btn btn-ghost btn-sm" disabled={busy} onClick={() => setWriting(false)}>
            Cancel
          </button>
        </div>
      </form>
    );
  }

  return (
    <div className="dh-admin-buttons">
      <button type="button" className="btn btn-secondary btn-sm" disabled={busy} onClick={() => setWriting(true)}>
        Publish as an idea
      </button>
      {data && data.ideas.length > 0 ? (
        <UntitledMenuSelect
          value=""
          options={[
            { value: "", label: "Add to an idea…" },
            ...data.ideas.map((idea) => ({ value: idea.id, label: idea.title })),
          ]}
          onChange={async (value) => {
            if (value && (await patch({ idea_id: value }))) refreshIdeas();
          }}
          disabled={busy}
          aria-label="Add to an idea"
        />
      ) : null}
    </div>
  );
}
