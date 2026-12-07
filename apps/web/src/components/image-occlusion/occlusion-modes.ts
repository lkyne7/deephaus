import type { OcclusionMode } from "@deephaus/shared";
import type { UntitledMenuOption } from "@/components/ui/untitled-controls";

/** How an occlusion card is studied, as the mode menus offer it. */
export const OCCLUSION_MODE_OPTIONS: Array<UntitledMenuOption & { value: OcclusionMode }> = [
  {
    value: "hide-all",
    label: "Hide all, guess one",
    triggerLabel: "Hide all",
    description: "Every label stays covered; one is asked at a time.",
  },
  {
    value: "hide-one",
    label: "Hide one, guess one",
    triggerLabel: "Hide one",
    description: "Only the asked label is covered; the rest stay readable.",
  },
];
