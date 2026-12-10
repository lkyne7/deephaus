import "server-only";

import { createHash, randomInt } from "node:crypto";
import { school_name_primary, verify } from "jbs-swot-email";
import { z } from "zod";
import { createServiceClient } from "@/lib/supabase/server";
import {
  canonicalUniversityDomain,
  findUniversityByEmailDomain,
  getUniversityById,
  universityMatchesDomain,
} from "@/lib/user/universities";

const RESERVED_USERNAMES = new Set([
  "admin",
  "api",
  "app",
  "auth",
  "dashboard",
  "deephaus",
  "dekki",
  "help",
  "login",
  "moderator",
  "profile",
  "root",
  "settings",
  "signup",
  "support",
  "system",
]);

/**
 * Email domains SWOT lists as abused (it guards JetBrains' free licences) that
 * were reviewed as the university's own student or staff mail. Exact domains
 * only, so an alumni or forwarding subdomain is never let in by its parent.
 */
const APPROVED_ABUSED_DOMAINS = new Set([
  "mail.utoronto.ca",
  "utexas.edu",
  "my.utexas.edu",
  "tamu.edu",
  "psu.edu",
  "hku.hk",
  "connect.hku.hk",
  "snu.ac.kr",
  "studio.unibo.it",
  "uniroma1.it",
  "studenti.uniroma1.it",
  "etu.sorbonne-universite.fr",
]);

const PERSONAL_EMAIL_DOMAINS = new Set([
  "gmail.com",
  "googlemail.com",
  "outlook.com",
  "hotmail.com",
  "live.com",
  "msn.com",
  "yahoo.com",
  "icloud.com",
  "me.com",
  "aol.com",
  "proton.me",
  "protonmail.com",
  "qq.com",
  "163.com",
  "naver.com",
]);

/** Why an address can't be used, so a client can offer the right next step. */
export type UniversityEmailProblem =
  | "invalid"
  | "mismatch"
  | "personal"
  | "alumni"
  | "review"
  | "unknown";

export class UniversityEmailError extends Error {
  constructor(
    readonly reason: UniversityEmailProblem,
    message: string,
  ) {
    super(message);
    this.name = "UniversityEmailError";
  }
}

const universityIdSchema = z.string().trim().min(1).max(240);

export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(3, "Username must be at least 3 characters")
  .max(30, "Username must be at most 30 characters")
  .regex(/^[a-z0-9_]+$/, "Use only lowercase letters, numbers, and underscores")
  .refine((value) => !RESERVED_USERNAMES.has(value), "That username is reserved");

export const profilePatchSchema = z
  .object({
    username: usernameSchema.optional(),
    full_name: z.string().trim().min(1, "Full name is required").max(80).optional(),
    university_id: universityIdSchema.nullable().optional(),
  })
  .refine(
    (value) =>
      value.username !== undefined ||
      value.full_name !== undefined ||
      value.university_id !== undefined,
    {
      message: "No profile changes provided",
    },
  );

export const universityEmailSchema = z.object({
  email: z.string().trim().toLowerCase().email("Enter a valid university email"),
});

export const universityVerificationSendSchema = universityEmailSchema.extend({
  university_id: universityIdSchema.optional(),
});

export const universityVerifySchema = universityEmailSchema.extend({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the six-digit code"),
});

export type UserProfile = {
  user_id: string;
  username: string;
  full_name: string;
  avatar_url: string | null;
  university_name: string | null;
  university_domain: string | null;
  university_email: string | null;
  university_email_verified_at: string | null;
};

export async function loadUserProfile(userId: string): Promise<UserProfile | null> {
  const service = createServiceClient();
  const { data, error } = await service
    .from("user_profiles")
    .select(
      "user_id, username, full_name, avatar_url, university_name, university_domain, university_email, university_email_verified_at",
    )
    .eq("user_id", userId)
    .maybeSingle();

  if (error) throw new Error(`Failed to load profile: ${error.message}`);
  return data as UserProfile | null;
}

/**
 * The broadest parent of a SWOT-only domain that names the same school, so
 * `students.school.edu` and `school.edu` count as one university.
 */
async function broadestSchoolDomain(emailDomain: string, schoolName: string): Promise<string> {
  const labels = emailDomain.split(".");
  let broadest = emailDomain;
  for (let start = 1; start <= labels.length - 2; start += 1) {
    const parent = labels.slice(start).join(".");
    if ((await school_name_primary(`student@${parent}`)) !== schoolName) break;
    broadest = parent;
  }
  return broadest;
}

/**
 * `jbs-swot-email` reads its list from a file beside itself and carries on with
 * an empty one when the file is missing, which lets alumni and abused domains
 * through. Keep it in `serverExternalPackages`, and stop here if it has no data.
 */
async function requireSchoolList(): Promise<void> {
  if (!(await verify("student@mit.edu")).valid) {
    throw new Error("The school email list did not load");
  }
}

export async function resolveUniversityEmail(
  email: string,
  selectedUniversityId?: string,
): Promise<{
  email: string;
  universityId: string | null;
  universityName: string;
  universityDomain: string;
}> {
  const normalized = email.trim().toLowerCase();
  const emailDomain = normalized.split("@")[1];
  if (!emailDomain) throw new UniversityEmailError("invalid", "Enter a valid university email");
  if (PERSONAL_EMAIL_DOMAINS.has(emailDomain)) {
    throw new UniversityEmailError(
      "personal",
      "That's a personal email. Use the address your university gave you.",
    );
  }

  const selectedUniversity = selectedUniversityId
    ? getUniversityById(selectedUniversityId)
    : null;
  if (selectedUniversityId && !selectedUniversity) {
    throw new UniversityEmailError("mismatch", "Select a university from the registry");
  }
  if (selectedUniversity && !universityMatchesDomain(selectedUniversity, emailDomain)) {
    throw new UniversityEmailError(
      "mismatch",
      "This email domain does not match the selected university",
    );
  }

  const university = selectedUniversity ?? findUniversityByEmailDomain(emailDomain);
  await requireSchoolList();
  const result = await verify(normalized);

  if (result.status === "stoplist") {
    throw new UniversityEmailError(
      "alumni",
      "Alumni and forwarding addresses can't be used. Use your current student or staff email.",
    );
  }
  if (result.status === "abused" && !APPROVED_ABUSED_DOMAINS.has(emailDomain) && university) {
    throw new UniversityEmailError(
      "review",
      `We can't verify ${university.name} addresses automatically yet.`,
    );
  }
  if (!result.valid && !university) {
    throw new UniversityEmailError(
      "unknown",
      `We don't recognize ${emailDomain} as a university.`,
    );
  }

  if (university) {
    return {
      email: normalized,
      universityId: university.id,
      universityName: university.name,
      universityDomain: canonicalUniversityDomain(university),
    };
  }

  const universityName = await school_name_primary(normalized);
  if (!universityName) {
    throw new UniversityEmailError("unknown", `We don't recognize ${emailDomain} as a university.`);
  }
  return {
    email: normalized,
    universityId: null,
    universityName,
    universityDomain: await broadestSchoolDomain(emailDomain, universityName),
  };
}

export function createUniversityVerificationCode(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

export function hashUniversityVerificationCode(
  userId: string,
  email: string,
  code: string,
): string {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("University verification is not configured");
  return createHash("sha256")
    .update(`${secret}:${userId}:${email.toLowerCase()}:${code}`)
    .digest("hex");
}
