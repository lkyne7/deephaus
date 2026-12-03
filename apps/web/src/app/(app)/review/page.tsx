import { Suspense } from "react";
import { StudyModeForUrl } from "@/components/study-mode-for-url";

/**
 * `/review` studies every deck with work today; `?decks=a,b` studies just those;
 * `?ahead=1` and `?learning=1` bring cards forward once nothing is due. The
 * query is read in the browser (see StudyModeForUrl).
 */
export default function ReviewPage() {
  return (
    <Suspense fallback={null}>
      <StudyModeForUrl />
    </Suspense>
  );
}
