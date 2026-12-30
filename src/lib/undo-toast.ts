/**
 * How long a toast that carries an Undo stays. Four seconds, the default, is
 * too short to read what was deleted and reach the button, least of all with a
 * screen reader or switch control; the undo is the only way back there.
 */
export const UNDO_TOAST_MS = 10_000;

/** The Undo of a toast, with the time to take it: `toast(x, undoAction(…))`. */
export function undoAction(t: (key: string) => string, onClick: () => void) {
  return {
    duration: UNDO_TOAST_MS,
    action: { label: t("common.undo"), onClick },
  };
}
