"use client";

import type { CSSProperties } from "react";
import { useLeftPane } from "@/components/create/left-pane";
import { SkeletonBar } from "@/components/ui/skeleton-bars";
import { DocumentSkeleton } from "@/components/ui/skeleton-patterns";
import "@/components/workbench/workbench.css";
import "@/components/create/create-chat.css";

/** The left pane's body until the deck's source or conversation is known. */
export function CreateLeftSkeleton() {
  return (
    <div className="dhc-left-doc" aria-hidden>
      <DocumentSkeleton />
    </div>
  );
}

/** The card list until its cards arrive; the filter pills too, when the pane isn't showing its own. */
export function CreateCardsSkeleton({ filters = true }: { filters?: boolean }) {
  return (
    <>
      {filters ? (
        <div className="dhc-filterbar dh-bench-filters" aria-hidden>
          <SkeletonBar width={124} height={28} radius={999} />
          <SkeletonBar width={114} height={28} radius={999} />
          <SkeletonBar width={94} height={28} radius={999} />
        </div>
      ) : null}
      <div className="dhc-rows-skeleton" aria-hidden>
        {Array.from({ length: 9 }, (_, row) => (
          <div key={row} className="dh-bench-row dh-bench-row--skeleton">
            <div className="dh-bench-row__body">
              <SkeletonBar width={`${58 - (row % 3) * 10}%`} height={13} style={{ margin: "3px 0 4px" }} />
              <SkeletonBar width={`${70 - (row % 2) * 16}%`} height={11} style={{ margin: "4px 0" }} />
              <SkeletonBar width="34%" height={9} style={{ margin: "5px 0" }} />
            </div>
          </div>
        ))}
      </div>
    </>
  );
}

/** Create's columns while the deck to open is looked up. Goes inside `.dhc-shell`. */
export function CreateWorkspaceSkeleton() {
  const { pane, open } = useLeftPane();
  return (
    <>
      <div className="dhc-pane-switch dhc-pane-switch--skeleton" aria-hidden>
        <SkeletonBar width={178} height={34} radius={10} />
      </div>
      <div
        className="dhc-workspace dhc-workspace--skeleton"
        data-left={open ? "open" : "closed"}
        style={{ "--dhc-left-width": `${pane.width}px` } as CSSProperties}
        role="status"
        aria-label="Loading Create"
      >
        <div className="dhc-chat dhc-left">
          <div className="dhc-chat__header">
            <SkeletonBar width={170} height={14} />
            <span className="dh-spacer" />
            <SkeletonBar width={116} height={30} radius={9} />
          </div>
          <CreateLeftSkeleton />
          <div className="dhc-dock">
            <div className="dhc-composer dhc-composer--docked">
              <SkeletonBar width="48%" height={13} style={{ margin: "8px 6px 9px" }} />
              <div className="dhc-composer__row">
                <SkeletonBar width={32} height={32} radius={10} />
                <SkeletonBar width={130} height={14} />
              </div>
            </div>
          </div>
        </div>
        <span className="dhc-workspace__line" />
        <div className="dhc-panel dhc-cards-col">
          <div className="dhc-cards-head-skeleton">
            <SkeletonBar height={32} radius={9} style={{ maxWidth: 260 }} />
            <span className="dh-spacer" />
            <SkeletonBar width={72} height={30} radius={8} style={{ flexShrink: 0 }} />
          </div>
          <CreateCardsSkeleton />
        </div>
      </div>
    </>
  );
}

/** The whole Create page while its route and code load. */
export function CreatePageSkeleton() {
  return (
    <div className="dhc-shell">
      <CreateWorkspaceSkeleton />
    </div>
  );
}
