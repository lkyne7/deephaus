"use client";

import useSWR from "swr";
import { AdminHead, AdminListSkeleton, type AdminTab } from "@/components/admin/admin-parts";
import { LoadErrorState } from "@/components/ui/load-error-state";
import { actionLabel, adminFetch, type AdminActionRow } from "@/lib/admin/client";

const ACTION_ICONS: Record<AdminActionRow["action"], string> = {
  delete_user: "ri-user-unfollow-line",
  verify_deck: "ri-verified-badge-line",
  unverify_deck: "ri-close-circle-line",
  remove_deck: "ri-delete-bin-line",
};

export function AdminLog({ onTab }: { onTab: (tab: AdminTab) => void }) {
  const { data, error, mutate } = useSWR<{ actions: AdminActionRow[] }>("/api/admin/actions", adminFetch);
  const actions = data?.actions;
  return (
    <div className="dh-bench dh-admin" data-panel="closed">
      <div className="dh-bench-main">
        <div className="dh-bench-top">
          <AdminHead tab="log" onTab={onTab} />
        </div>
        <div className="dh-bench-list" role="list" aria-label="Admin log" tabIndex={0}>
          {!actions && error ? (
            <LoadErrorState label="the admin log" onRetry={() => void mutate()} />
          ) : !actions ? (
            <AdminListSkeleton label="Loading the admin log" />
          ) : actions.length === 0 ? (
            <div className="dh-empty">
              <h2>No admin actions yet</h2>
              <p>Deletions, verifications and removals are listed here.</p>
            </div>
          ) : (
            actions.map((action) => (
              <div key={action.id} role="listitem" className="dh-bench-row dh-admin-log-row">
                <i className={ACTION_ICONS[action.action] ?? "ri-shield-user-line"} aria-hidden />
                <div className="dh-bench-row__body">
                  <div className="dh-community-row__title">{actionLabel(action)}</div>
                  <div className="dh-community-row__meta">
                    {new Date(action.created_at).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" })}
                    {" · "}
                    {action.target_type === "user" ? "User" : "Deck"} {action.target_id}
                  </div>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
