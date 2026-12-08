// @vitest-environment jsdom
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { OfflineReconnect, offlineReconnectScript } from "../offline-reconnect";

/** Load the server HTML the way the offline fallback arrives: no React in the browser. */
function serveWithoutHydration() {
  document.body.innerHTML = renderToStaticMarkup(<OfflineReconnect />);
  const reload = vi.fn();
  vi.stubGlobal("location", { ...window.location, reload });
  // Inline scripts in innerHTML don't run in jsdom, so run it as the browser would.
  new Function(document.getElementById("offline-reconnect")!.textContent!)();
  return reload;
}

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

it("ships its behaviour as an inline script, not a client component", () => {
  const html = renderToStaticMarkup(<OfflineReconnect />);
  expect(html).toContain('id="offline-retry"');
  expect(html).toContain(offlineReconnectScript);
});

it("reloads when the connection comes back, without React", () => {
  const reload = serveWithoutHydration();
  window.dispatchEvent(new Event("online"));
  expect(reload).toHaveBeenCalledTimes(1);
});

it("reloads when Try again is pressed, without React", () => {
  const reload = serveWithoutHydration();
  document.getElementById("offline-retry")!.click();
  expect(reload).toHaveBeenCalledTimes(1);
});
