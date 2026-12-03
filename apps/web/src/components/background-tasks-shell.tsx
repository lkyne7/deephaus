"use client";

import { useRouter } from "next/navigation";
import { useEffect, type ReactNode } from "react";
import { BackgroundTasksBanner } from "@/components/background-tasks-banner";
import { BackgroundTasksProvider } from "@/lib/background-tasks/context";
import { setTaskNotificationNavigator } from "@/lib/background-tasks/notify";

export function BackgroundTasksShell({ children }: { children: ReactNode }) {
  const router = useRouter();
  // A click on a "cards ready" notification moves within the app: a page load
  // would end any upload still running in this tab.
  useEffect(() => {
    setTaskNotificationNavigator((url) => router.push(url));
    return () => setTaskNotificationNavigator(null);
  }, [router]);

  return (
    <BackgroundTasksProvider>
      {children}
      <BackgroundTasksBanner />
    </BackgroundTasksProvider>
  );
}
