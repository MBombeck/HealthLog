/**
 * A stored instant in a `DateTimeField`, and back.
 *
 * The field holds a local `yyyy-MM-ddTHH:mm`, so the seconds of a stored
 * instant are not in its text. An edit therefore reads the field against the
 * stored instant: text the person left as it opened stands for the stored
 * instant, to the millisecond, and only changed text is a new time. A form
 * that re-parsed its text moved every row it saved to the full minute, which
 * split a blood pressure reading, doubled a synced one on the next full sync
 * and moved a mood entry to another day.
 */

/** The field's text for an instant, in the browser's zone. */
export function instantFieldValue(instant: string | Date): string {
  const at = new Date(instant);
  if (Number.isNaN(at.getTime())) return "";
  return new Date(at.getTime() - at.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 16);
}

/** The field's text for now: the default of a new entry, the cap of an edit. */
export function nowFieldValue(): string {
  return instantFieldValue(new Date());
}

/**
 * The ISO instant the field's text stands for, or null when it does not read.
 * An edit passes the instant the field opened with.
 */
export function instantFromField(
  text: string,
  stored?: string | null,
): string | null {
  if (stored && text !== "" && text === instantFieldValue(stored)) {
    return new Date(stored).toISOString();
  }
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
