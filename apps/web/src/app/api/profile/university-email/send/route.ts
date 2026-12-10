import { NextResponse } from "next/server";
import { Resend } from "resend";
import { requireUser } from "@/lib/auth";
import { captureServerException } from "@/lib/posthog-server";
import { createServiceClient } from "@/lib/supabase/server";
import {
  createUniversityVerificationCode,
  hashUniversityVerificationCode,
  resolveUniversityEmail,
  UniversityEmailError,
  universityVerificationSendSchema,
} from "@/lib/user/profile";
import {
  CODE_TTL_MINUTES,
  loadPendingVerification,
  returnDailyCode,
  takeDailyCode,
  universityCodeEmail,
} from "@/lib/user/university-verification";

/**
 * These failures are answered here, so nothing else reports them, and they
 * usually mean nobody can verify until someone fixes the email settings.
 */
async function reportSendFailure(userId: string, message: string, properties = {}) {
  console.error(message);
  await captureServerException(
    new Error(message),
    { route: "/api/profile/university-email/send", ...properties },
    userId,
  );
}

export async function POST(request: Request) {
  const { user, response } = await requireUser();
  if (response) return response;

  const parsed = universityVerificationSendSchema.safeParse(
    await request.json().catch(() => null),
  );
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid email", reason: "invalid" },
      { status: 400 },
    );
  }

  let university: Awaited<ReturnType<typeof resolveUniversityEmail>>;
  try {
    university = await resolveUniversityEmail(
      parsed.data.email,
      parsed.data.university_id,
    );
  } catch (error) {
    if (error instanceof UniversityEmailError) {
      return NextResponse.json({ error: error.message, reason: error.reason }, { status: 400 });
    }
    console.error("University lookup failed:", error);
    return NextResponse.json({ error: "Failed to send verification code" }, { status: 500 });
  }

  const apiKey = process.env.RESEND_API_KEY;
  const from = process.env.UNIVERSITY_VERIFICATION_FROM_EMAIL;
  if (!apiKey || !from) {
    await reportSendFailure(user!.id, "University verification email is not configured");
    return NextResponse.json(
      { error: "University verification isn't available right now. Try again later." },
      { status: 503 },
    );
  }

  const service = createServiceClient();
  try {
    // Only the same address waits: someone who mistyped can correct it at once.
    const pending = await loadPendingVerification(service, user!.id);
    if (pending?.email === university.email && pending.resend_in_seconds > 0) {
      return NextResponse.json(
        {
          error: "We just sent a code to this address. Wait a minute before asking for another.",
          reason: "cooldown",
          pending,
        },
        { status: 429, headers: { "Retry-After": String(pending.resend_in_seconds) } },
      );
    }
    if (!(await takeDailyCode(service, user!.id))) {
      return NextResponse.json(
        { error: "You've asked for too many codes today. Try again tomorrow.", reason: "limit" },
        { status: 429 },
      );
    }
  } catch (error) {
    console.error("Verification lookup failed:", error);
    return NextResponse.json({ error: "Failed to send verification code" }, { status: 500 });
  }

  const code = createUniversityVerificationCode();
  const now = new Date();
  const expiresAt = new Date(now.getTime() + CODE_TTL_MINUTES * 60_000);
  const { error: saveError } = await service.from("university_email_verifications").upsert({
    user_id: user!.id,
    email: university.email,
    university_name: university.universityName,
    university_domain: university.universityDomain,
    code_hash: hashUniversityVerificationCode(user!.id, university.email, code),
    attempts: 0,
    sent_at: now.toISOString(),
    expires_at: expiresAt.toISOString(),
  });
  if (saveError) {
    await returnDailyCode(service, user!.id);
    console.error("Verification challenge save failed:", saveError.message);
    return NextResponse.json({ error: "Failed to send verification code" }, { status: 500 });
  }

  const resend = new Resend(apiKey);
  const { error: sendError } = await resend.emails.send({
    from,
    to: university.email,
    ...universityCodeEmail(code, university.universityName),
  });
  if (sendError) {
    await service.from("university_email_verifications").delete().eq("user_id", user!.id);
    await returnDailyCode(service, user!.id);
    await reportSendFailure(
      user!.id,
      `University verification email failed: ${sendError.message}`,
      { email_error: sendError.name, email_status: sendError.statusCode },
    );
    // The address already passed our checks, and Resend reports bounces later.
    return NextResponse.json(
      { error: "We couldn't send the email. The problem is on our side, not with your address. Try again later." },
      { status: 502 },
    );
  }

  return NextResponse.json({
    ok: true,
    university_id: university.universityId,
    university_name: university.universityName,
    email: university.email,
    expires_in_seconds: CODE_TTL_MINUTES * 60,
    resend_in_seconds: 60,
  });
}
