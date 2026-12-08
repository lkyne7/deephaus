/**
 * The theme's storage key and pre-paint script, shared by the client store
 * (components/theme-provider.tsx) and the root layout. Deliberately not
 * "use client", for the same reason as lib/ui/card-font-config.ts.
 */
export const THEME_STORAGE_KEY = "deephaus.theme";

/**
 * Inlined in the root layout's <head>. Reads `localStorage` and sets
 * `data-theme` while the HTML is parsed, before any bundle loads, so there's
 * no flash of the wrong palette ("system" leaves it to the CSS media query).
 * Keep this string self-contained: it runs in isolation.
 */
export const themeInitScript = `(() => {
  try {
    var stored = localStorage.getItem("${THEME_STORAGE_KEY}");
    if (stored === "light" || stored === "dark") {
      document.documentElement.setAttribute("data-theme", stored);
    }
  } catch (_) {}
})();`;
