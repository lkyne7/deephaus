/**
 * Anki's import screen leaves "Import any learning progress" unticked in a new
 * profile (checked against Anki 25.09). Unticked, every card arrives as new and
 * the exported schedules and review history are dropped, so a finished export
 * that carries progress says so.
 */
export const ANKI_IMPORT_PROGRESS_HINT = "In Anki, tick “Import any learning progress”.";

/** The finished-export line: the hint when the package carries any schedule or review history. */
export function ankiExportReadyLabel(carriesProgress: boolean): string {
  return carriesProgress ? `Export ready. ${ANKI_IMPORT_PROGRESS_HINT}` : "Export ready";
}
