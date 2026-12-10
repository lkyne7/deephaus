import { ExamForm } from "@/components/exams/exam-form";
import { parseDateParam } from "@/lib/onboarding/setup-exam";

type NewExamPageProps = {
  searchParams: Promise<{ deck?: string | string[]; date?: string | string[] }>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default async function NewExamPage({ searchParams }: NewExamPageProps) {
  const { deck, date } = await searchParams;
  const deckId = typeof deck === "string" && UUID.test(deck) ? deck : undefined;
  return <ExamForm deckId={deckId} date={parseDateParam(date)} />;
}
