"use client";

import { createContext, useContext, type ReactNode } from "react";
import type { OnboardingAnswers } from "@deephaus/shared";
import type { PlanKey } from "@/lib/billing/plans";

export type AppShellUser = {
  id?:string;
  displayName: string;
  plan: PlanKey;
  /** What they answered in the current setup; null for accounts from before it. */
  setup?: OnboardingAnswers | null;
};

const AppShellUserContext = createContext<AppShellUser | null>(null);

export function AppShellUserProvider({
  value,
  children,
}: {
  value: AppShellUser;
  children: ReactNode;
}) {
  return <AppShellUserContext.Provider value={value}>{children}</AppShellUserContext.Provider>;
}

export function useAppShellUser(): AppShellUser {
  const ctx = useContext(AppShellUserContext);
  if (!ctx) throw new Error("AppShellUserProvider required");
  return ctx;
}

export function useOptionalAppShellUser(){return useContext(AppShellUserContext);}
