import type { GrantRow } from "@/lib/queries/use-account-grants";

/**
 * What ending this particular access does, as one paragraph.
 *
 * Exported and pure because the dialog it feeds only exists after a click, and
 * an SSR render cannot see inside it — the same reason `endOfDayIso` is
 * exported from the invite card. The composition is the thing worth pinning:
 * which sentences appear, and which one is omitted when its number is unknown.
 *
 * Two extra sentences for a grant that could put something in the record, and
 * only for one: a read grant never did, so telling its owner that "anything
 * they entered stays" would describe something that cannot have happened. The
 * condition is "not READ" rather than "is WRITE", so the level that can also
 * change and remove entries carries both sentences too — for a manage grant
 * the question "what happens to what they did" is the sharper one, not the
 * softer. The last sentence is the honest bound on attribution: the activity
 * view answers "who entered what" for as long as the audit window reaches, and
 * that window is the operator's setting.
 *
 * v1.37.0 — `retentionDays` is required, and that is the whole fix. It used to
 * be optional and came from a second query, so the disclosure appeared only
 * when that query happened to have answered: two owners performing the same
 * act read different paragraphs, and the one who read less had no way to tell.
 * The number rides the grant list now, so a caller with a grant to revoke
 * cannot be without it and this function has no branch that omits the
 * sentence.
 */
export function revokeBody({
  t,
  access,
  name,
  retentionDays,
}: {
  t: (key: string, params?: Record<string, string | number>) => string;
  access: GrantRow["access"];
  name: string;
  /** The audit window, off the same payload the row came from. */
  retentionDays: number;
}): string {
  const lines = [t("recordSharing.given.revokeBody", { name })];
  if (access !== "READ") {
    lines.push(t("recordSharing.given.revokeEntriesStay"));
    lines.push(
      t("recordSharing.given.revokeAttribution", { days: retentionDays }),
    );
  }
  return lines.join(" ");
}
