"use client";

import { useMemo, useRef, useState } from "react";
import useSWRInfinite from "swr/infinite";
import {
  AdminAvatar,
  AdminHead,
  AdminListSkeleton,
  agoLabel,
  fullDate,
  isBeingDeleted,
  PLAN_NAMES,
  type AdminTab,
} from "@/components/admin/admin-parts";
import { UserPanel } from "@/components/admin/user-panel";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { UntitledMenuSelect } from "@/components/ui/untitled-controls";
import { BenchPanelClose, BenchPanelProvider, BenchResizer, useBenchPanel } from "@/components/workbench/bench-resizer";
import { handleListKeyDown, useSlashToSearch } from "@/components/workbench/list-keyboard";
import { useCollapsingHead } from "@/components/workbench/use-collapsing-head";
import { useListSelection } from "@/components/workbench/use-list-selection";
import { useSettled } from "@/components/workbench/use-settled";
import { adminFetch, type AdminUser, type AdminUserList } from "@/lib/admin/client";
import {
  DEFAULT_USER_FILTERS,
  hasUserFilters,
  USER_FILTER_KEYS,
  USER_FILTERS,
  USER_SORTS,
  USERS_PAGE_SIZE,
  usersUrl,
  type UserFilterKey,
  type UserFilters,
} from "@/lib/admin/user-filters";
import { countLabel } from "@/lib/community/labels";

const FILTER_NAMES: Record<UserFilterKey, string> = {
  plan: "Plan",
  subscription: "Subscription",
  activity: "Activity",
  joined: "Joined",
  account: "Type of user",
};

export function AdminUsers({ onTab }: { onTab: (tab: AdminTab) => void }) {
  const benchPanel = useBenchPanel("admin");
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const headCollapsed = useCollapsingHead(listRef);
  useSlashToSearch(searchRef);

  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<UserFilters>(DEFAULT_USER_FILTERS);
  const q = useSettled(query.trim(), 250);
  const { data, error, size, setSize, isValidating, mutate } = useSWRInfinite<AdminUserList>(
    (page: number, previous: AdminUserList | null) =>
      previous && previous.users.length < USERS_PAGE_SIZE ? null : usersUrl(q, filters, page * USERS_PAGE_SIZE),
    adminFetch,
    { keepPreviousData: true, revalidateFirstPage: false },
  );

  // An account made while paging shifts the pages, so one can arrive twice.
  const users = useMemo(() => {
    const byId = new Map<string, AdminUser>();
    for (const page of data ?? []) for (const user of page.users) if (!byId.has(user.id)) byId.set(user.id, user);
    return [...byId.values()];
  }, [data]);
  const total = data?.[0]?.total ?? 0;
  const more = (data?.[data.length - 1]?.users.length ?? 0) === USERS_PAGE_SIZE && users.length < total;
  const { focusedId, focused, focusOnly, moveFocus } = useListSelection(users);
  // Holding an arrow key doesn't load every account it passes.
  const settledId = useSettled(focusedId, 160);

  const filtered = hasUserFilters(filters);
  const change = (next: Partial<UserFilters>) => {
    setFilters((current) => ({ ...current, ...next }));
    listRef.current?.scrollTo({ top: 0 });
  };

  return (
    <BenchPanelProvider value={benchPanel}>
      <div className="dh-bench dh-admin" {...benchPanel.benchProps}>
        <BenchResizer panel={benchPanel} />
        <div className="dh-bench-main">
          <div className="dh-bench-top" data-head={headCollapsed ? "collapsed" : "open"}>
            <AdminHead tab="users" onTab={onTab} />
            <label className="untitled-search dh-bench-search">
              <i className="ri-search-line" aria-hidden />
              <input
                ref={searchRef}
                type="search"
                className="untitled-search-input"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search by name, email, username or user id…"
                aria-label="Search users"
              />
              <kbd className="dh-kbd">/</kbd>
            </label>
            <div className="dh-bench-filters">
              {USER_FILTER_KEYS.map((key) => (
                <div key={key} className="dh-bench-filter" data-active={filters[key] !== "all" ? "" : undefined}>
                  <UntitledMenuSelect
                    value={filters[key]}
                    onChange={(value) => change({ [key]: value })}
                    aria-label={FILTER_NAMES[key]}
                    menuWidth={230}
                    options={[...USER_FILTERS[key]]}
                  />
                </div>
              ))}
              {filtered ? (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => change({ ...DEFAULT_USER_FILTERS, sort: filters.sort })}
                >
                  Clear
                </button>
              ) : null}
              <span className="dh-spacer" />
              <div
                className="dh-bench-filter"
                data-active={filters.sort !== DEFAULT_USER_FILTERS.sort ? "" : undefined}
              >
                <UntitledMenuSelect
                  icon="ri-arrow-up-down-line"
                  value={filters.sort}
                  onChange={(value) => change({ sort: value })}
                  aria-label="Sort users"
                  menuWidth={190}
                  align="end"
                  options={[...USER_SORTS]}
                />
              </div>
              {data ? <span className="dh-bench-count">{countLabel(total, "user")}</span> : null}
            </div>
          </div>

          <div
            ref={listRef}
            className="dh-bench-list"
            role="list"
            aria-label="Users"
            tabIndex={0}
            onKeyDown={(e) =>
              handleListKeyDown(e, {
                moveFocus,
                toggleFocused: () => undefined,
                selectAll: () => undefined,
                clearSelection: () => undefined,
                hasSelection: false,
                homeEnd: true,
              })
            }
          >
            {!data && error ? (
              <LoadErrorState label="users" onRetry={() => void mutate()} />
            ) : !data ? (
              <AdminListSkeleton label="Loading users" avatar />
            ) : users.length === 0 ? (
              <div className="dh-empty">
                <h2>No users match</h2>
                <p>Try another search or fewer filters.</p>
                {filtered || query ? (
                  <button
                    type="button"
                    className="btn btn-secondary"
                    onClick={() => {
                      setQuery("");
                      change({ ...DEFAULT_USER_FILTERS, sort: filters.sort });
                    }}
                  >
                    Clear filters
                  </button>
                ) : null}
              </div>
            ) : (
              <>
                {users.map((user) => (
                  <UserRow
                    key={user.id}
                    user={user}
                    focused={user.id === focusedId}
                    onClick={() => {
                      benchPanel.show();
                      focusOnly(user.id);
                    }}
                  />
                ))}
                {more ? (
                  <div className="dh-bench-more">
                    <button
                      type="button"
                      className="btn btn-secondary btn-sm"
                      disabled={isValidating}
                      onClick={() => void setSize(size + 1)}
                    >
                      {isValidating ? "Loading…" : "Show more"}
                    </button>
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>

        <aside className="dh-panel dh-panel--float dh-bench-panel" aria-label="Selected user">
          {focused ? (
            <UserPanel
              key={focused.id}
              user={focused}
              ready={settledId === focused.id}
              onDeleted={() => void mutate()}
            />
          ) : (
            <div className="dh-bench-panel__empty">
              <span>Select a user</span>
              <BenchPanelClose corner />
            </div>
          )}
        </aside>
      </div>
    </BenchPanelProvider>
  );
}

function UserRow({ user, focused, onClick }: { user: AdminUser; focused: boolean; onClick: () => void }) {
  const name = user.full_name?.trim();
  return (
    <div
      role="listitem"
      aria-current={focused ? "true" : undefined}
      className={`dh-bench-row dh-admin-user${focused ? " is-selected" : ""}`}
      onClick={onClick}
    >
      <AdminAvatar user={user} />
      <div className="dh-bench-row__body">
        <div className="dh-community-row__title">{name || user.email || user.id}</div>
        <div className="dh-community-row__desc">
          {[name ? user.email : null, user.username ? `@${user.username}` : null].filter(Boolean).join(" · ")}
        </div>
        <div className="dh-community-row__meta">
          {[
            user.last_active_at ? `Active ${agoLabel(user.last_active_at)}` : "Never active",
            countLabel(user.review_count, "review"),
            countLabel(user.deck_count, "deck"),
            `Joined ${fullDate(user.created_at)}`,
          ].join(" · ")}
        </div>
      </div>
      {isBeingDeleted(user) ? <span className="dh-pill dh-admin-pill--danger">Being deleted</span> : null}
      {user.is_admin ? <span className="dh-pill dh-pill--outline">Admin</span> : null}
      <span className={`dh-pill${user.plan === "basic" ? "" : " dh-pill--accent"}`}>
        {PLAN_NAMES[user.plan] ?? user.plan}
      </span>
    </div>
  );
}
