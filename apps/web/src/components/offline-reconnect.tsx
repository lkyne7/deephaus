/**
 * Script for the offline fallback: reload when the connection returns or when
 * "Try again" is pressed.
 */
export const offlineReconnectScript =
  "(function(){var r=function(){location.reload()};addEventListener('online',r);" +
  "var b=document.getElementById('offline-retry');if(b)b.addEventListener('click',r)})();";

/**
 * "Try again" for the offline fallback, wired by a plain inline script rather
 * than React. The fallback is served for pages that were never downloaded, so
 * its own route chunk usually isn't cached either: offline it fails to load,
 * the page never hydrates, and a client component's `online` listener and
 * onClick never ran (the button did nothing and the page stayed up after
 * reconnecting). The inline script runs as soon as the HTML is parsed.
 */
export function OfflineReconnect() {
  return (
    <>
      <button id="offline-retry" type="button" className="btn btn-secondary">
        Try again
      </button>
      <script id="offline-reconnect" dangerouslySetInnerHTML={{ __html: offlineReconnectScript }} />
    </>
  );
}
