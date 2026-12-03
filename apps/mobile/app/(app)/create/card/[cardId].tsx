import { CardEditorScreen } from "@/components/card-editor/card-editor-screen";

// Cards opened from Create edit in place, so Create stays the active area.
export default function CreateCardScreen() {
  return <CardEditorScreen fallbackHref="/create" />;
}
