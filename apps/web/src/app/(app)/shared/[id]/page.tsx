import { Suspense } from "react";
import { SharedDeckView } from "@/components/shared-deck/shared-deck-view";

export const metadata = { title: "Shared deck" };

export default async function SharedDeckPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return (
    <Suspense>
      <SharedDeckView publicationId={id} />
    </Suspense>
  );
}
