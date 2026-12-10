import { NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { createServiceClient } from "@/lib/supabase/server";
import { loadUserProfile, resolveUniversityEmail } from "@/lib/user/profile";
import { loadPendingVerification } from "@/lib/user/university-verification";

/**
 * Where this person is in verifying: the code they were sent, if it still
 * works, and their sign-in email when it is already a university one.
 */
export async function GET() {
  const { user, response } = await requireUser();
  if (response) return response;

  try {
    const [pending, profile] = await Promise.all([
      loadPendingVerification(createServiceClient(), user!.id),
      loadUserProfile(user!.id),
    ]);
    const suggestedEmail =
      user!.email && !profile?.university_email_verified_at
        ? await resolveUniversityEmail(user!.email).then(
            (university) => university.email,
            () => null,
          )
        : null;
    return NextResponse.json({ pending, suggested_email: suggestedEmail });
  } catch (error) {
    console.error("University verification state failed:", error);
    return NextResponse.json({ error: "Failed to load verification" }, { status: 500 });
  }
}
