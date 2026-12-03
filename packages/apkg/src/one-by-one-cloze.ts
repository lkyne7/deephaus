import { Model } from "ankipack";

/**
 * A fixed id, so every export shares one note type and importing a later export
 * into Anki updates these notes instead of making "Cloze (one by one)-xxxxx" copies.
 */
export const ONE_BY_ONE_CLOZE_MODEL_ID = 1_732_000_000_007;

/** The switch field. The name matches AnKing's, so importing reads it back. */
export const ONE_BY_ONE_FIELD = "One by one";

/**
 * Front side script. Anki (2.1.56 and later, AnkiMobile and AnkiDroid on the
 * same engine) writes each asked blank as `<span class="cloze" data-cloze="answer">`.
 * The script shows those answers one at a time, top to bottom: a tap on a blank,
 * the Reveal next button or N shows the next one, and Show all or "," shows the
 * rest. Show Answer still works as usual. On an older Anki without `data-cloze`
 * the script finds no blanks and the card behaves like a normal cloze.
 */
const FRONT_SCRIPT = `<script>
(function () {
  var w = window;
  if (w.dekkiOneByOneKeys) document.removeEventListener("keydown", w.dekkiOneByOneKeys);
  w.dekkiOneByOneKeys = null;
  var bar = document.getElementById("dekki-obo");
  var blanks = [].slice.call(document.querySelectorAll(".cloze[data-cloze]"));
  if (!bar || blanks.length < 2) return;
  var nextButton = document.getElementById("dekki-obo-next");
  var allButton = document.getElementById("dekki-obo-all");
  var shown = 0;
  function update() {
    blanks.forEach(function (blank, i) {
      blank.classList.toggle("dekki-obo-current", i === shown);
    });
    if (shown >= blanks.length) {
      bar.hidden = true;
      return;
    }
    nextButton.textContent = "Reveal next  " + (shown + 1) + " of " + blanks.length;
  }
  function next() {
    if (shown >= blanks.length) return;
    var blank = blanks[shown];
    shown += 1;
    blank.innerHTML = blank.getAttribute("data-cloze");
    blank.classList.add("dekki-obo-shown");
    update();
  }
  function all() {
    while (shown < blanks.length) next();
  }
  function on(element, action) {
    element.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      action();
    });
  }
  blanks.forEach(function (blank) { on(blank, next); });
  on(nextButton, next);
  on(allButton, all);
  w.dekkiOneByOneKeys = function (event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === "n" || event.key === "N") {
      event.preventDefault();
      next();
    } else if (event.key === ",") {
      event.preventDefault();
      all();
    }
  };
  document.addEventListener("keydown", w.dekkiOneByOneKeys);
  bar.hidden = false;
  update();
})();
</script>`;

/** The answer side drops the front's key handler, so N does nothing there. */
const BACK_SCRIPT = `<script>
if (window.dekkiOneByOneKeys) {
  document.removeEventListener("keydown", window.dekkiOneByOneKeys);
  window.dekkiOneByOneKeys = null;
}
</script>`;

const FRONT = `{{cloze:Text}}
{{#${ONE_BY_ONE_FIELD}}}
<div id="dekki-obo" class="dekki-obo" hidden>
<button type="button" id="dekki-obo-next" class="dekki-obo-button">Reveal next</button>
<button type="button" id="dekki-obo-all" class="dekki-obo-button dekki-obo-quiet">Show all</button>
<div class="dekki-obo-hint">Tap a blank or press N for the next one, "," for all.</div>
</div>
${FRONT_SCRIPT}
{{/${ONE_BY_ONE_FIELD}}}`;

const BACK = `{{cloze:Text}}

<hr id="answer">

{{Back Extra}}
${BACK_SCRIPT}`;

const CSS = `.card {
  font-family: arial;
  font-size: 20px;
  line-height: 1.5;
  text-align: center;
  color: black;
  background-color: white;
}

.cloze {
  font-weight: bold;
  color: blue;
}

.nightMode .cloze {
  color: lightblue;
}

.dekki-obo-current {
  text-decoration: underline dotted;
  text-underline-offset: 4px;
  cursor: pointer;
}

.dekki-obo {
  margin-top: 24px;
}

.dekki-obo[hidden] {
  display: none;
}

.dekki-obo-button {
  font: inherit;
  font-size: 16px;
  padding: 6px 14px;
  margin: 4px;
  border-radius: 8px;
  border: 1px solid #c8c8c8;
  background: #f4f4f4;
  color: inherit;
  cursor: pointer;
}

.dekki-obo-quiet {
  background: transparent;
}

.nightMode .dekki-obo-button {
  border-color: #555;
  background: #333;
}

.nightMode .dekki-obo-quiet {
  background: transparent;
}

.dekki-obo-hint {
  margin-top: 8px;
  font-size: 13px;
  color: #888;
}
`;

/**
 * Anki's Cloze note type with AnKing's "One by one" field added. Filled in, the
 * asked blanks are revealed one at a time on the front, as in Dekki's study.
 * Cleared in Anki, the card works like any other cloze.
 */
export function oneByOneClozeModel(): Model {
  return new Model({
    id: ONE_BY_ONE_CLOZE_MODEL_ID,
    name: "Cloze (one by one)",
    type: "cloze",
    css: CSS,
    fields: [
      { name: "Text" },
      { name: "Back Extra" },
      { name: ONE_BY_ONE_FIELD, description: "Fill in (e.g. y) to reveal the blanks one at a time" },
    ],
    templates: [{ name: "Cloze", questionFormat: FRONT, answerFormat: BACK }],
  });
}
