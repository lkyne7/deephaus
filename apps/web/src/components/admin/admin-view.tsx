"use client";

import { useSearchParams } from "next/navigation";
import { useState } from "react";
import { isAdminTab, type AdminTab } from "@/components/admin/admin-parts";
import { AdminDecks } from "@/components/admin/admin-decks";
import { AdminFeedback } from "@/components/admin/admin-feedback";
import { AdminIdeas } from "@/components/admin/admin-ideas";
import { AdminLog } from "@/components/admin/admin-log";
import { AdminUsers } from "@/components/admin/admin-users";
import "@/components/workbench/workbench.css";
import "@/components/community/community.css";
import "@/components/insights/insights.css";
import "@/components/feedback/feedback.css";
import "./admin.css";

/**
 * Dekki team tools: users, Community decks, feedback, ideas and the log of
 * admin actions. `?tab=feedback&item=` opens one report (the Slack alert's link).
 */
export function AdminView() {
  const params = useSearchParams();
  const wanted = params.get("tab");
  const [tab, setTab] = useState<AdminTab>(isAdminTab(wanted) ? wanted : "users");
  if (tab === "decks") return <AdminDecks onTab={setTab} />;
  if (tab === "feedback") return <AdminFeedback onTab={setTab} openId={params.get("item")} />;
  if (tab === "ideas") return <AdminIdeas onTab={setTab} />;
  if (tab === "log") return <AdminLog onTab={setTab} />;
  return <AdminUsers onTab={setTab} />;
}
