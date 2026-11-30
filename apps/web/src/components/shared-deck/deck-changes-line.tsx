"use client";

import Link from "next/link";
import { useState } from "react";
import useSWR from "swr";
import { countLabel } from "@/lib/community/labels";
import { fetchJson, sharedKeys, type DeckShareState } from "@/lib/community/shared-client";
import { ChangesDialog } from "./changes-dialog";
import "./shared-deck.css";

/**
 * In the deck pane of a shared deck: how many of the person's edits are only
 * in their copy, with Suggest (or Publish, for a maintainer), and a way to the
 * deck's own page. Nothing for a deck that isn't shared.
 */
export function DeckChangesLine({ deckId, deckTitle }: { deckId: string; deckTitle: string }) {
  const { data, mutate } = useSWR<DeckShareState>(sharedKeys.byDeck(deckId), fetchJson, {
    revalidateOnFocus: true,
  });
  const [open, setOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  if (!data?.publicationId) return null;

  const pending = data.pending ?? 0;
  const page = `/shared/${data.publicationId}`;
  return (
    <>
      {pending > 0 ? (
        <div className="dh-sd-changes" role="status">
          <span className="dh-sd-dot" aria-hidden />
          <span className="dh-sd-changes__text">
            <b>{countLabel(pending, "edit")}</b> {pending === 1 ? "is" : "are"} only in your copy
          </span>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => setOpen(true)}>
            {data.canPublish ? "Publish" : "Suggest"}
          </button>
        </div>
      ) : null}
      {notice ? <p className="dh-sd-muted">{notice}</p> : null}
      <Link href={page} className="dh-sd-muted" style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
        <i className="ri-team-line" aria-hidden />
        {data.isSource ? "Shared deck: suggestions, history and people" : "Shared deck: history and suggestions"}
        <i className="ri-arrow-right-s-line" aria-hidden />
      </Link>
      {open ? (
        <ChangesDialog
          publicationId={data.publicationId}
          deckTitle={deckTitle}
          publish={!!data.canPublish}
          onClose={() => setOpen(false)}
          onDone={(message) => {
            setOpen(false);
            setNotice(message);
            void mutate();
          }}
        />
      ) : null}
    </>
  );
}
