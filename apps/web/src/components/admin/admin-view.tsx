"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import useSWR from "swr";
import { countLabel, learnerLabel } from "@/lib/community/labels";
import {
  actionLabel,
  adminFetch,
  AdminRequestError,
  type AdminActionRow,
  type AdminDeck,
  type AdminUser,
  type AdminUserDetail,
} from "@/lib/admin/client";
import "@/components/workbench/workbench.css";
import "@/components/shared-deck/shared-deck.css";
import "./admin.css";

type Tab = "users" | "decks" | "log";
type DeckFilter = "all" | "verified" | "unverified" | "reported";

const DECK_FILTERS: Array<{ key: DeckFilter; label: string }> = [
  { key: "all", label: "All" },
  { key: "verified", label: "Verified" },
  { key: "unverified", label: "Not verified" },
  { key: "reported", label: "Reported" },
];

const VISIBILITY_LABELS: Record<string, string> = {
  public: "Public",
  unlisted: "Unlisted",
  university: "University",
  private: "Private",
};

function shortDate(iso: string | null): string {
  if (!iso) return "never";
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

function useDebounced(value: string, ms = 250): string {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setDebounced(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return debounced;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong";
}

export function AdminView() {
  const [tab, setTab] = useState<Tab>("users");
  const [query, setQuery] = useState("");
  const [deckFilter, setDeckFilter] = useState<DeckFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const q = useDebounced(query.trim());

  const users = useSWR<{ users: AdminUser[] }>(
    tab === "users" ? `/api/admin/users?q=${encodeURIComponent(q)}` : null,
    adminFetch,
    { keepPreviousData: true },
  );
  const decks = useSWR<{ decks: AdminDeck[] }>(
    tab === "decks" ? `/api/admin/decks?q=${encodeURIComponent(q)}&filter=${deckFilter}` : null,
    adminFetch,
    { keepPreviousData: true },
  );
  const log = useSWR<{ actions: AdminActionRow[] }>(tab === "log" ? "/api/admin/actions" : null, adminFetch);

  const switchTab = (next: Tab) => {
    setTab(next);
    setQuery("");
    setSelectedId(null);
  };

  const userRows = users.data?.users ?? [];
  const deckRows = decks.data?.decks ?? [];
  const actionRows = log.data?.actions ?? [];
  const selectedUser = tab === "users" ? (userRows.find((u) => u.id === selectedId) ?? null) : null;
  const selectedDeck = tab === "decks" ? (deckRows.find((d) => d.id === selectedId) ?? null) : null;
  const loadError = (tab === "users" ? users.error : tab === "decks" ? decks.error : log.error) as unknown;

  return (
    <div className="dh-bench dh-admin">
      <section className="dh-bench-main" aria-label="Admin">
        <div className="dh-bench-top">
          <div className="dh-bench-head">
            <h1 className="dh-title">Admin</h1>
          </div>
          <div className="dh-bench-filters" role="group" aria-label="Admin sections">
            {(
              [
                ["users", "Accounts"],
                ["decks", "Community decks"],
                ["log", "Log"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className="dh-filter"
                aria-pressed={tab === key}
                onClick={() => switchTab(key)}
              >
                {label}
              </button>
            ))}
          </div>
          {tab !== "log" ? (
            <label className="untitled-search dh-bench-search">
              <i className="ri-search-line" aria-hidden />
              <input
                type="search"
                className="untitled-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={tab === "users" ? "Search by email, username or user id…" : "Search by title, deck id or publisher id…"}
                aria-label={tab === "users" ? "Search accounts" : "Search decks"}
              />
            </label>
          ) : null}
          {tab === "decks" ? (
            <div className="dh-bench-filters">
              {DECK_FILTERS.map((option) => (
                <button
                  key={option.key}
                  type="button"
                  className="dh-filter"
                  aria-pressed={deckFilter === option.key}
                  onClick={() => {
                    setDeckFilter(option.key);
                    setSelectedId(null);
                  }}
                >
                  {option.label}
                </button>
              ))}
              <span className="dh-spacer" />
              {decks.data ? <span className="dh-bench-count">{countLabel(deckRows.length, "deck")}</span> : null}
            </div>
          ) : null}
        </div>

        <div className="dh-bench-list" role="listbox" aria-label={tab === "users" ? "Accounts" : tab === "decks" ? "Decks" : "Admin log"}>
          {loadError ? <p className="dh-sd-error dh-admin-pad">{errorText(loadError)}</p> : null}

          {tab === "users"
            ? userRows.map((user) => (
                <button
                  key={user.id}
                  type="button"
                  role="option"
                  aria-selected={selectedId === user.id}
                  className={`dh-admin-row${selectedId === user.id ? " is-selected" : ""}`}
                  onClick={() => setSelectedId(user.id)}
                >
                  <span className="dh-admin-row__title">
                    {user.email ?? user.id}
                    {user.is_admin ? <span className="dh-pill dh-pill--accent">Admin</span> : null}
                    {user.deletion_status && user.deletion_status !== "complete" ? (
                      <span className="dh-pill dh-pill--outline">Deleting</span>
                    ) : null}
                  </span>
                  <span className="dh-admin-row__meta">
                    {[
                      user.username ? `@${user.username}` : null,
                      `${user.plan[0]?.toUpperCase()}${user.plan.slice(1)}`,
                      `Joined ${shortDate(user.created_at)}`,
                      `Last sign-in ${shortDate(user.last_sign_in_at)}`,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              ))
            : null}

          {tab === "decks"
            ? deckRows.map((deck) => (
                <button
                  key={deck.id}
                  type="button"
                  role="option"
                  aria-selected={selectedId === deck.id}
                  className={`dh-admin-row${selectedId === deck.id ? " is-selected" : ""}`}
                  onClick={() => setSelectedId(deck.id)}
                >
                  <span className="dh-admin-row__title">
                    {deck.title}
                    {deck.verified_at ? <VerifiedPill /> : null}
                    {deck.open_reports > 0 ? (
                      <span className="dh-pill dh-pill--outline">{countLabel(deck.open_reports, "open report")}</span>
                    ) : null}
                  </span>
                  <span className="dh-admin-row__meta">
                    {[
                      VISIBILITY_LABELS[deck.visibility ?? "public"],
                      countLabel(deck.card_count, "card"),
                      learnerLabel(deck.subscriber_count),
                      deck.author ? `@${deck.author}` : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </button>
              ))
            : null}

          {tab === "log"
            ? actionRows.map((action) => (
                <div key={action.id} className="dh-admin-row dh-admin-row--static">
                  <span className="dh-admin-row__title">{actionLabel(action)}</span>
                  <span className="dh-admin-row__meta">
                    {new Date(action.created_at).toLocaleString("en-US")} · {action.target_type} {action.target_id}
                  </span>
                </div>
              ))
            : null}

          {!loadError &&
          ((tab === "users" && users.data && userRows.length === 0) ||
            (tab === "decks" && decks.data && deckRows.length === 0) ||
            (tab === "log" && log.data && actionRows.length === 0)) ? (
            <div className="dh-empty">
              <h2>{tab === "log" ? "No admin actions yet" : "Nothing matches"}</h2>
              <p>{tab === "log" ? "Deletions, verifications and removals are listed here." : "Try another search."}</p>
            </div>
          ) : null}
        </div>
      </section>

      {tab !== "log" ? (
        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected">
          {selectedUser ? (
            <UserPanel
              key={selectedUser.id}
              user={selectedUser}
              onDeleted={() => {
                setSelectedId(null);
                void users.mutate();
              }}
            />
          ) : selectedDeck ? (
            <DeckPanel
              key={selectedDeck.id}
              deck={selectedDeck}
              onChanged={() => void decks.mutate()}
              onRemoved={() => {
                setSelectedId(null);
                void decks.mutate();
              }}
            />
          ) : (
            <div className="dh-bench-panel__empty">
              {tab === "users" ? "Pick an account." : "Pick a deck."}
            </div>
          )}
        </aside>
      ) : null}
    </div>
  );
}

function VerifiedPill() {
  return (
    <span className="dh-pill dh-pill--accent" title="Checked by the Dekki team">
      <i className="ri-verified-badge-fill" aria-hidden />
      Verified
    </span>
  );
}

function UserPanel({ user, onDeleted }: { user: AdminUser; onDeleted: () => void }) {
  const detail = useSWR<AdminUserDetail>(`/api/admin/users/${user.id}`, adminFetch);
  const [confirmEmail, setConfirmEmail] = useState("");
  const [needsSubscriptionAck, setNeedsSubscriptionAck] = useState(false);
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const emailMatches = Boolean(user.email) && confirmEmail.trim().toLowerCase() === user.email!.toLowerCase();
  const deleting = user.deletion_status != null && user.deletion_status !== "complete";

  async function remove() {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/users/${user.id}`, {
        method: "DELETE",
        body: JSON.stringify({
          confirm_email: confirmEmail,
          acknowledge_subscription_cancellation: acknowledged || undefined,
        }),
      });
      setDone(true);
      onDeleted();
    } catch (e) {
      if (e instanceof AdminRequestError && e.code === "ACTIVE_SUBSCRIPTION_RENEWS") setNeedsSubscriptionAck(true);
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  const data = detail.data;
  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <div className="dh-bench-panel__heading">
          <b className="dh-bench-panel__title">{user.email ?? user.id}</b>
          <span className="dh-sd-quiet">{user.full_name || (user.username ? `@${user.username}` : "No profile")}</span>
        </div>
      </div>
      <div className="dh-panel__body dh-admin-panel__body">
        <dl className="dh-admin-facts">
          <dt>User id</dt>
          <dd><code>{user.id}</code></dd>
          <dt>Plan</dt>
          <dd>
            {user.plan} ({user.billing_status})
            {data?.billing?.source ? ` via ${data.billing.source}` : ""}
            {data?.billing?.will_renew ? ", renews" : ""}
          </dd>
          <dt>Joined</dt>
          <dd>{shortDate(user.created_at)}</dd>
          <dt>Last sign-in</dt>
          <dd>{shortDate(user.last_sign_in_at)}</dd>
          <dt>Decks</dt>
          <dd>{data ? data.deck_count : "…"}</dd>
        </dl>

        {data && data.publications.length > 0 ? (
          <div>
            <div className="dh-admin-label">Published to Community</div>
            <ul className="dh-admin-list">
              {data.publications.map((p) => (
                <li key={p.id}>
                  {p.title} <span className="dh-sd-quiet">· {VISIBILITY_LABELS[p.visibility] ?? p.visibility} · {learnerLabel(p.subscriber_count)}</span>
                  {p.verified_at ? <VerifiedPill /> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {detail.error ? <p className="dh-sd-error">{errorText(detail.error)}</p> : null}

        {user.is_admin ? (
          <p className="dh-sd-quiet">This account has the admin role, so it can&apos;t be deleted here.</p>
        ) : done || deleting ? (
          <p className="dh-sd-quiet">Deletion is under way. Files and the sign-in are removed in the background.</p>
        ) : (
          <div className="dh-admin-danger">
            <div className="dh-admin-label">Delete account</div>
            <p className="dh-sd-quiet">
              Removes the account, its decks, cards, files and progress, the same way as deleting it from Settings.
              Its Community decks are removed too; people who added them keep their copies. This can&apos;t be undone.
            </p>
            <input
              className="input"
              placeholder="Type the account's email to confirm"
              aria-label="Type the account's email to confirm"
              value={confirmEmail}
              onChange={(e) => setConfirmEmail(e.target.value)}
              autoComplete="off"
            />
            {needsSubscriptionAck ? (
              <label className="dh-admin-check">
                <input type="checkbox" checked={acknowledged} onChange={(e) => setAcknowledged(e.target.checked)} />
                I understand deleting the account doesn&apos;t cancel its subscription.
              </label>
            ) : null}
            {error ? <p className="dh-sd-error">{error}</p> : null}
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={busy || !emailMatches || (needsSubscriptionAck && !acknowledged)}
              onClick={remove}
            >
              {busy ? "Deleting…" : "Delete account"}
            </button>
          </div>
        )}
      </div>
    </>
  );
}

function DeckPanel({
  deck,
  onChanged,
  onRemoved,
}: {
  deck: AdminDeck;
  onChanged: () => void;
  onRemoved: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const listed = deck.visibility === "public" || deck.visibility === "university" || deck.visibility == null;

  async function setVerified(verified: boolean) {
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/decks/${deck.id}`, { method: "PATCH", body: JSON.stringify({ verified }) });
      onChanged();
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (
      !window.confirm(
        `Remove “${deck.title}” from Community?\n\n${learnerLabel(deck.subscriber_count)} added it. They keep their copy but stop getting updates. The publisher keeps their own deck. This can't be undone.`,
      )
    )
      return;
    setBusy(true);
    setError(null);
    try {
      await adminFetch(`/api/admin/decks/${deck.id}`, { method: "DELETE" });
      onRemoved();
    } catch (e) {
      setError(errorText(e));
      setBusy(false);
    }
  }

  return (
    <>
      <div className="dh-panel__head dh-bench-panel__head">
        <div className="dh-bench-panel__heading">
          <b className="dh-bench-panel__title">{deck.title}</b>
          <span className="dh-sd-quiet">{deck.author ? `@${deck.author}` : deck.publisher_id}</span>
        </div>
      </div>
      <div className="dh-panel__body dh-admin-panel__body">
        {deck.description ? <p>{deck.description}</p> : null}
        <dl className="dh-admin-facts">
          <dt>Deck id</dt>
          <dd><code>{deck.id}</code></dd>
          <dt>Visibility</dt>
          <dd>{VISIBILITY_LABELS[deck.visibility ?? "public"]}</dd>
          <dt>Cards</dt>
          <dd>{deck.card_count.toLocaleString("en-US")}</dd>
          <dt>Learners</dt>
          <dd>{deck.subscriber_count.toLocaleString("en-US")}</dd>
          <dt>Rating</dt>
          <dd>{deck.rating_count ? `${Number(deck.avg_rating ?? 0).toFixed(1)} (${countLabel(deck.rating_count, "rating")})` : "None yet"}</dd>
          <dt>Open reports</dt>
          <dd>{deck.open_reports}</dd>
          <dt>Published</dt>
          <dd>{shortDate(deck.published_at)}</dd>
          <dt>Verified</dt>
          <dd>{deck.verified_at ? shortDate(deck.verified_at) : "No"}</dd>
        </dl>
        {error ? <p className="dh-sd-error">{error}</p> : null}
      </div>
      <div className="dh-panel__foot dh-bench-panel__foot dh-admin-foot">
        <button type="button" className="btn btn-ghost btn-sm dh-admin-remove" disabled={busy} onClick={remove}>
          Remove from Community
        </button>
        <span className="dh-spacer" />
        {listed ? (
          <Link className="btn btn-ghost btn-sm" href={`/community?deck=${encodeURIComponent(deck.id)}`}>
            Open
          </Link>
        ) : null}
        <button
          type="button"
          className={`btn btn-sm ${deck.verified_at ? "btn-secondary" : "btn-primary"}`}
          disabled={busy}
          onClick={() => setVerified(!deck.verified_at)}
        >
          {deck.verified_at ? "Remove verification" : "Verify"}
        </button>
      </div>
    </>
  );
}
