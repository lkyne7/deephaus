"use client";

import { useState } from "react";
import type { AdminTab } from "@/components/admin/admin-parts";
import { AdminDecks } from "@/components/admin/admin-decks";
import { AdminLog } from "@/components/admin/admin-log";
import { AdminUsers } from "@/components/admin/admin-users";
import "@/components/workbench/workbench.css";
import "@/components/community/community.css";
import "@/components/insights/insights.css";
import "./admin.css";

/** Dekki team tools: users, Community decks and the log of admin actions. */
export function AdminView() {
  const [tab, setTab] = useState<AdminTab>("users");
  if (tab === "decks") return <AdminDecks onTab={setTab} />;
  if (tab === "log") return <AdminLog onTab={setTab} />;
  return <AdminUsers onTab={setTab} />;
}
