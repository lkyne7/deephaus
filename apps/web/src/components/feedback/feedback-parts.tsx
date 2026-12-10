import type { FeedbackStatus } from "@deephaus/shared";
import { SkeletonBar } from "@/components/ui/skeleton-bars";

/** A status, tinted once something is happening or done. */
export function StatusPill({ status, label }: { status: FeedbackStatus; label: string }) {
  const tone = status === "open" || status === "closed" ? "dh-pill--outline" : "dh-pill--accent";
  return <span className={`dh-pill ${tone}`}>{label}</span>;
}

/** Screenshots someone attached. Each opens full size in a new tab. */
export function Screenshots({ urls }: { urls: string[] }) {
  if (urls.length === 0) return null;
  return (
    <div className="dh-fb-shots">
      {urls.map((url, i) => (
        <a key={url} className="dh-fb-shot" href={url} target="_blank" rel="noopener noreferrer">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt={`Screenshot ${i + 1}`} />
        </a>
      ))}
    </div>
  );
}

export function FeedbackListSkeleton({ label }: { label: string }) {
  return (
    <div aria-busy aria-label={label}>
      {Array.from({ length: 6 }, (_, row) => (
        <div key={row} className="dh-bench-row dh-bench-row--skeleton">
          <div className="dh-bench-row__body">
            <SkeletonBar width={`${46 - (row % 3) * 7}%`} height={14} />
            <SkeletonBar width={`${66 - (row % 2) * 12}%`} height={12} style={{ marginTop: 8 }} />
          </div>
        </div>
      ))}
    </div>
  );
}
