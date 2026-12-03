// Card links leave the app window for the system browser; only web pages and
// email addresses may be handed to shell.openExternal.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { isExternalLinkUrl } = require("../dist/main/external-links.js");

test("web pages and email addresses open in the system browser", () => {
  for (const url of ["https://example.com", "http://example.com/a?b=1#c", "mailto:a@example.com"]) {
    assert.equal(isExternalLinkUrl(url), true, url);
  }
});

test("other schemes are never handed to the system", () => {
  for (const url of [
    "javascript:alert(1)",
    "data:text/html,<b>x</b>",
    "file:///etc/passwd",
    "smb://server/share",
    "vscode://file/x",
    "deephaus-desktop://decks",
    "https://exa mple.com",
    "mailto:",
    "",
    null,
    42,
  ]) {
    assert.equal(isExternalLinkUrl(url), false, String(url));
  }
});
