import { safeLinkHref } from "@deephaus/shared";
import * as WebBrowser from "expo-web-browser";
import { Linking } from "react-native";

/**
 * Open a link from a card: web pages in the in-app system browser (Safari
 * View Controller / Custom Tabs), email addresses in the mail app. Anything
 * that is not an http(s) or mailto link is ignored.
 */
export async function openCardLink(raw: string): Promise<void> {
  const href = safeLinkHref(raw);
  if (!href) return;
  try {
    if (/^mailto:/i.test(href)) await Linking.openURL(href);
    else await WebBrowser.openBrowserAsync(href, { dismissButtonStyle: "close" });
  } catch (error) {
    console.warn("Could not open card link", error);
  }
}
