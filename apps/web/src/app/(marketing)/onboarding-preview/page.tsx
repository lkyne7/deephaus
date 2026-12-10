import { notFound } from "next/navigation";
import { OnboardingFlow } from "@/components/onboarding/onboarding-flow";
import { ONBOARDING_STEPS } from "@/lib/onboarding/types";

type Props = {
  searchParams: Promise<{ step?: string }>;
};

/** Dev-only visual preview of the setup questions (no auth required). */
export default async function OnboardingPreviewPage({ searchParams }: Props) {
  if (process.env.NODE_ENV === "production") notFound();

  const { step } = await searchParams;
  const stepIndex = step ? ONBOARDING_STEPS.indexOf(step as (typeof ONBOARDING_STEPS)[number]) : 0;
  return <OnboardingFlow initialStep={stepIndex >= 0 ? stepIndex : 0} previewMode />;
}
