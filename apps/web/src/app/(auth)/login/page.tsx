import { redirect } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { safeNextPath } from "@/lib/auth-next";
import { isOnboardingCompleted } from "@/lib/onboarding/metadata";
import { createClient } from "@/lib/supabase/server";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; error?: string }>;
}) {
  const { next, error } = await searchParams;
  const safeNext = safeNextPath(next);

  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (user) {
    redirect(safeNext ?? (isOnboardingCompleted(user) ? "/dashboard" : "/onboarding"));
  }
  // /auth/callback sends a sign-in link that could not be used here.
  return <AuthForm mode="login" next={safeNext ?? undefined} linkFailed={error === "link"} />;
}
