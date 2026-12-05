/**
 * What the Care page's one "Add" button offers on each of its views.
 *
 * The header belongs to the page, so the button stands in one place on every
 * tab; what it opens follows the tab. Two kinds on a tab make it a menu.
 */
export type CareAddKind = "reminder" | "visit" | "series" | "procedure";

/** The view a kind is created in. */
export const CARE_ADD_VIEW: Record<CareAddKind, string> = {
  reminder: "vorsorge",
  visit: "visits",
  series: "visits",
  procedure: "procedures",
};

/** The body-site view lists procedures by where they were, so it adds one. */
const KINDS_BY_VIEW: Record<string, readonly CareAddKind[]> = {
  vorsorge: ["reminder"],
  visits: ["visit", "series"],
  procedures: ["procedure"],
  "body-sites": ["procedure"],
};

/**
 * The kinds the caller may add on a view. A checkup reminder is the record
 * owner's alone (MANAGE on measurements); a visit, a series and a procedure
 * are WRITE under the profile section (`POST /api/encounters`).
 */
export function careAddKinds(
  view: string,
  can: { manageReminders: boolean; writeVisits: boolean },
): CareAddKind[] {
  return (KINDS_BY_VIEW[view] ?? []).filter((kind) =>
    kind === "reminder" ? can.manageReminders : can.writeVisits,
  );
}
