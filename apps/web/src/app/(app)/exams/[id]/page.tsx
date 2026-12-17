import { ExamDetail } from "@/components/exams/exam-detail";

type ExamPageProps = {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ edit?: string | string[] }>;
};

export default async function ExamPage({ params, searchParams }: ExamPageProps) {
  const [{ id }, { edit }] = await Promise.all([params, searchParams]);
  return <ExamDetail examId={id} editing={edit === "1"} />;
}
