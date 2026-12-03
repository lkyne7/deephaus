import { requireOptionalNativeModule } from "expo";
import { Share } from "react-native";

type ClipboardModule = {
  setStringAsync(text: string, options?: Record<string, unknown>): Promise<boolean>;
};

/**
 * expo-clipboard's native side, when this build includes it. Builds made
 * before it was added don't, so it's looked up optionally rather than imported
 * (an import would throw at launch on those builds).
 */
const nativeClipboard = requireOptionalNativeModule<ClipboardModule>("ExpoClipboard");

/**
 * Puts text on the clipboard. On a build without the clipboard module it opens
 * the share sheet instead, which has its own Copy.
 */
export async function copyText(text: string): Promise<"copied" | "shared" | "failed"> {
  try {
    if (nativeClipboard) {
      await nativeClipboard.setStringAsync(text, {});
      return "copied";
    }
    await Share.share({ message: text });
    return "shared";
  } catch {
    return "failed";
  }
}
