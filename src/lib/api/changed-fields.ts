/**
 * The body of an edit: what differs between the body the form would have sent
 * as it opened and the one it sends now.
 *
 * An update reads an omitted key as "leave it alone" and `null` as "clear it".
 * A form that sent its create body on an edit got both wrong: a field it only
 * filled with a default was written as if the person had chosen it, and a
 * field the person emptied was left out, so the old value stayed while the
 * form said it was saved. `clearable` names the keys the update accepts
 * `null` for; one that held a value and holds none now is sent as `null`.
 */
export function changedFields<T extends object, C extends keyof T>(
  before: T,
  after: T,
  clearable: readonly C[],
): { [K in keyof T]?: T[K] | (K extends C ? null : never) } {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(after)) {
    if (value === undefined) continue;
    const was = (before as Record<string, unknown>)[key];
    if (JSON.stringify(value) !== JSON.stringify(was)) out[key] = value;
  }
  for (const key of clearable) {
    if (before[key] !== undefined && after[key] === undefined) {
      out[key as string] = null;
    }
  }
  return out as ReturnType<typeof changedFields<T, C>>;
}
