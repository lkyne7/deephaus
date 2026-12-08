import { BadgePill, type BadgeTone } from "@/components/ui/badge-pill";
import type { IconName } from "@/components/ui/icon";

type CommunityDeckRelation = "owned" | "subscribed" | "community";

type CommunityDeckRelationSource = {
  is_owner?: boolean;
  is_subscribed?: boolean;
};

function relationForDeck(deck: CommunityDeckRelationSource): CommunityDeckRelation {
  if (deck.is_owner) return "owned";
  if (deck.is_subscribed) return "subscribed";
  return "community";
}

const RELATION_META: Record<
  CommunityDeckRelation,
  { label: string; icon: IconName; tone: BadgeTone }
> = {
  owned: { label: "Yours", icon: "share", tone: "gray" },
  subscribed: { label: "In your decks", icon: "bookmark", tone: "brand" },
  community: { label: "Community", icon: "earth", tone: "gray" },
};

/** The Dekki team checked this Community deck. */
export function CommunityDeckVerifiedBadge() {
  return <BadgePill label="Verified" icon="verified" tone="brand" />;
}

export function CommunityDeckRelationBadge({
  deck,
}: {
  deck: CommunityDeckRelationSource;
}) {
  const meta = RELATION_META[relationForDeck(deck)];
  return <BadgePill label={meta.label} icon={meta.icon} tone={meta.tone} />;
}
