import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { AppShellLoader } from "@/components/app-shell-loader";
import { PowerSyncProvider } from "@/components/powersync-provider";
import { PageHeaderProvider } from "@/components/page-header-context";
import { BackgroundTasksShell } from "@/components/background-tasks-shell";
import type { SidebarUser } from "@/components/sidebar";
import { CardSearchProvider } from "@/lib/card-search/context";
import { AppDataProvider } from "@/lib/client-cache/provider";
import { AppShellUserProvider } from "@/lib/client-cache/user-context";
import { loadBillingStatus } from "@/lib/billing/server";
import { isStaffAdmin } from "@/lib/admin/access";
import { REQUEST_PATH_HEADER, signInPath } from "@/lib/auth-next";
import { getAuthUser } from "@/lib/data/server-auth";
import { currentSetupAnswers, isOnboardingCompleted } from "@/lib/onboarding/metadata";
import { shouldOfferProductTour } from "@/lib/onboarding/product-tour";
import { ProductTour } from "@/components/onboarding/product-tour";
import { getDisplayNameFromUser, makeInitials } from "@/lib/user/display-name";
import { loadUserProfile } from "@/lib/user/profile";
import { SettingsProvider } from "@/components/settings/settings-context";
import { DesktopIntegration } from "@/components/desktop/desktop-integration";
import { ReminderDeviceSync } from "@/components/notifications/reminder-device-sync";
import { StudyTimezoneSync } from "@/components/study/study-timezone-sync";

function formatMonthYear(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "long", year: "numeric" });
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await getAuthUser();

  if (!user) {
    redirect(signInPath((await headers()).get(REQUEST_PATH_HEADER)));
  }

  if (!isOnboardingCompleted(user)) {
    redirect("/onboarding");
  }

  const email = user.email ?? "";
  const [profile, billing, isAdmin] = await Promise.all([
    loadUserProfile(user.id),
    loadBillingStatus(user.id).catch(() => null),
    isStaffAdmin(user.id).catch(() => false),
  ]);
  const name = profile?.full_name || getDisplayNameFromUser(user);
  const initials = makeInitials(name, email);

  const sidebarUser: SidebarUser = {
    name,
    email,
    initials,
    avatarUrl: profile?.avatar_url ?? null,
    isAdmin,
  };
  const settingsAccount = {
    id: user.id,
    name,
    email,
    initials,
    memberSince: formatMonthYear(user.created_at),
  };

  return (
    <PowerSyncProvider>
      <AppShellUserProvider
        value={{ id: user.id, displayName: name, plan: billing?.plan ?? "basic", setup: currentSetupAnswers(user) }}
      >
        <AppDataProvider>
        <PageHeaderProvider>
          <CardSearchProvider>
            {/* Settings wraps the tasks shell so the tasks banner can open billing. */}
            <SettingsProvider account={settingsAccount}>
              <BackgroundTasksShell>
                <DesktopIntegration />
                <ReminderDeviceSync />
                <StudyTimezoneSync />
                <Suspense fallback={null}>
                  <ProductTour autoStart={shouldOfferProductTour(user)} userId={user.id} />
                </Suspense>
                <AppShellLoader sidebarUser={sidebarUser}>{children}</AppShellLoader>
              </BackgroundTasksShell>
            </SettingsProvider>
          </CardSearchProvider>
        </PageHeaderProvider>
        </AppDataProvider>
      </AppShellUserProvider>
    </PowerSyncProvider>
  );
}
