import { Suspense } from "react";
import { FeedbackView } from "@/components/feedback/feedback-view";

export const metadata = { title: "Feedback" };

export default function FeedbackPage() {
  return (
    <Suspense fallback={null}>
      <FeedbackView />
    </Suspense>
  );
}
