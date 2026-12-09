"use client";

import dynamic from "next/dynamic";
import { CreatePageSkeleton } from "@/components/create/create-skeleton";
import type { DeckImportMode } from "@/components/deck-import-view";
import { OfflineNotice } from "@/components/offline-gate";
import type { CreateComposerParams } from "@/lib/decks/create-link";
import { useOnline } from "@/lib/offline/use-online";

const CreateDeckView = dynamic(
  () => import("@/components/create-deck-view").then((m) => m.CreateDeckView),
  { ssr: false, loading: () => <CreatePageSkeleton /> },
);

type Props = {
  initialDeckId: string | null;
  initialSourceId?: string | null;
  initialCardId?: string | null;
  initialImportMode?: DeckImportMode | null;
  initialPrompt?: string | null;
  initialComposer?: CreateComposerParams;
  initialNew?: boolean;
  greetingName?: string | null;
};

export function CreateDeckPageClient({
  initialDeckId,
  initialSourceId,
  initialCardId,
  initialImportMode,
  initialPrompt,
  initialComposer,
  initialNew,
  greetingName,
}: Props) {
  const online = useOnline();
  return (
    <>
      {!online && (
        <div style={{ padding: "12px 16px 0" }}>
          <OfflineNotice feature="AI card generation" />
        </div>
      )}
      <CreateDeckView
        initialDeckId={initialDeckId}
        initialSourceId={initialSourceId}
        initialCardId={initialCardId}
        initialImportMode={initialImportMode}
        initialPrompt={initialPrompt}
        initialComposer={initialComposer}
        initialNew={initialNew}
        greetingName={greetingName}
      />
    </>
  );
}
