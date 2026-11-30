"use client";

import type { ComposerSourceAction } from "@/components/create/create-composer";

/**
 * Empty states for a deck with nothing in it yet. All three columns stay on
 * screen, each showing what will fill it, so the layout makes sense before the
 * first card exists.
 */

const SOURCE_TILES: Array<{ id: ComposerSourceAction; label: string; detail: string; icon: string }> = [
  { id: "document", label: "Document", detail: "PDF, Word, slides", icon: "ri-file-text-line" },
  { id: "website", label: "Website", detail: "An article or page", icon: "ri-global-line" },
  { id: "youtube", label: "YouTube", detail: "A lecture or video", icon: "ri-youtube-line" },
  { id: "notion", label: "Notion", detail: "A page you wrote", icon: "ri-notion-line" },
  { id: "drive", label: "Drive", detail: "Docs and slides", icon: "ri-drive-line" },
];

/** Left pane before anything is added: the page title and the ways to start. */
export function CreateWelcome({
  disabled,
  onSource,
  onImport,
}: {
  disabled?: boolean;
  onSource: (action: ComposerSourceAction) => void;
  onImport: () => void;
}) {
  return (
    <div className="dhc-welcome">
      <div className="dhc-welcome__head">
        <h1 className="dh-title">Create</h1>
        <p className="dhc-welcome__lede">
          Add a source and it opens here, beside your cards. Or name a topic below and start from
          scratch.
        </p>
      </div>

      <div className="dhc-welcome__label">Start from a source</div>
      <div className="dhc-welcome__tiles">
        {SOURCE_TILES.map((tile) => (
          <button
            key={tile.id}
            type="button"
            className="dhc-welcome__tile"
            disabled={disabled}
            onClick={() => onSource(tile.id)}
          >
            <span className="dhc-welcome__icon" aria-hidden>
              <i className={tile.icon} />
            </span>
            <span className="dhc-welcome__text">
              <span className="dhc-welcome__name">{tile.label}</span>
              <span className="dhc-welcome__detail">{tile.detail}</span>
            </span>
          </button>
        ))}
        <button
          type="button"
          className="dhc-welcome__tile"
          disabled={disabled}
          onClick={onImport}
        >
          <span className="dhc-welcome__icon" aria-hidden>
            <i className="ri-download-2-line" />
          </span>
          <span className="dhc-welcome__text">
            <span className="dhc-welcome__name">Import</span>
            <span className="dhc-welcome__detail">Anki or Quizlet</span>
          </span>
        </button>
      </div>

      <p className="dhc-welcome__drop">
        <i className="ri-drag-drop-line" aria-hidden />
        You can also drop files anywhere on this page, or paste notes into the box below.
      </p>
    </div>
  );
}

/** Card list with no cards: faint example rows showing what will land here. */
export function CardsEmptyPreview({
  disabled,
  onWriteCard,
}: {
  disabled?: boolean;
  onWriteCard: () => void;
}) {
  return (
    <div className="dhc-cards-empty">
      <div className="dhc-ghost-list" aria-hidden>
        <div className="dhc-ghost-group">
          <span className="dhc-ghost-bar" style={{ width: 14, height: 14, borderRadius: 4 }} />
          <span className="dhc-ghost-bar" style={{ width: 96 }} />
        </div>
        {[0.86, 0.7, 0.78].map((width, index) => (
          <div key={index} className="dhc-ghost-row">
            <span className="dhc-ghost-lines">
              <span className="dhc-ghost-bar dhc-ghost-bar--q" style={{ width: `${width * 100}%` }} />
              <span className="dhc-ghost-bar" style={{ width: `${(width - 0.28) * 100}%` }} />
              <span className="dhc-ghost-bar dhc-ghost-bar--meta" />
            </span>
          </div>
        ))}
      </div>
      <div className="dhc-cards-empty__copy">
        <div className="dhc-empty-title">Your cards will appear here</div>
        <p className="dhc-empty-text">
          New cards stream in as they&apos;re written, grouped by the source they came from.
        </p>
        <button
          type="button"
          className="create-topbar-control dhc-cards-empty__write"
          disabled={disabled}
          onClick={onWriteCard}
        >
          <i className="ri-edit-line create-topbar-control__icon" aria-hidden />
          Write one yourself
        </button>
      </div>
    </div>
  );
}

/** Card panel before the deck has any cards: the editor's outline. */
export function CardPanelEmptyPreview() {
  return (
    <div className="dhc-side-preview">
      <div className="dhc-ghost-editor" aria-hidden>
        <div className="dhc-ghost-field">
          <span className="dhc-ghost-field__label">Front</span>
          <span className="dhc-ghost-field__box">
            <span className="dhc-ghost-bar dhc-ghost-bar--q" style={{ width: "72%" }} />
          </span>
        </div>
        <div className="dhc-ghost-field">
          <span className="dhc-ghost-field__label">Back</span>
          <span className="dhc-ghost-field__box">
            <span className="dhc-ghost-bar" style={{ width: "54%" }} />
          </span>
        </div>
        <div className="dhc-ghost-field">
          <span className="dhc-ghost-field__label">Source</span>
          <span className="dhc-ghost-quote">
            <span className="dhc-ghost-bar" style={{ width: "88%" }} />
            <span className="dhc-ghost-bar" style={{ width: "62%" }} />
          </span>
        </div>
      </div>
      <div className="dhc-side-preview__copy">
        <div className="dhc-empty-title">Open a card to edit it</div>
        <p className="dhc-empty-text">
          Pick any card in the list. It opens here with the passage it came from.
        </p>
      </div>
    </div>
  );
}
