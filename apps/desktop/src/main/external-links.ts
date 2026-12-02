/**
 * Which addresses the desktop app hands to the system browser. Card links
 * (and any other page outside the app) open there, never inside the app
 * window, and only web pages and email addresses qualify: `shell.openExternal`
 * would otherwise launch whatever app claims a scheme (`file:`, `smb:`, …).
 *
 * Kept free of Electron imports so it can be tested with plain Node.
 */
export function isExternalLinkUrl(raw: unknown): raw is string {
  if (typeof raw !== "string" || /[\u0000-\u001f\u007f\s]/.test(raw)) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "mailto:") return url.pathname.length > 0;
  return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.length > 0;
}
