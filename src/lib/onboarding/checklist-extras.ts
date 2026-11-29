/**
 * The optional parts of a first setup (`GET /api/onboarding/extras`,
 * deprecated, removed in 2.0): the emergency card, the care calendar feed,
 * sharing, imports, the doctor report schedule and the iPhone app, each with
 * whether it applies to the record in front of the caller and whether it is
 * set up. Inside a managed profile the guardian holds its emergency card, its
 * care calendar and its report schedule (`requireGuardianAuth`), while the
 * person-only parts (sharing, imports, the iPhone app) stay away.
 *
 * Pure: shared by the route, the OpenAPI registry and the tests.
 */

export const CHECKLIST_EXTRA_IDS = [
  "emergencyCard",
  "careFeed",
  "sharing",
  "imports",
  "reportSchedule",
  "iosApp",
] as const;

export type ChecklistExtraId = (typeof CHECKLIST_EXTRA_IDS)[number];

export interface ChecklistExtraPresence {
  /** Whether the row means anything for the record in front of the caller. */
  applies: boolean;
  /** Whether it is already set up. */
  done: boolean;
}

export type ChecklistExtrasDto = Record<
  ChecklistExtraId,
  ChecklistExtraPresence
>;

/** The rows that belong to the person themselves, never to a managed record. */
const PERSON_ONLY: ReadonlySet<ChecklistExtraId> = new Set([
  "sharing",
  "imports",
  "iosApp",
]);

/** Applicability from the record kind: own record, or a managed profile. */
export function checklistExtraApplies(
  id: ChecklistExtraId,
  recordKind: "self" | "managed",
): boolean {
  return recordKind === "self" || !PERSON_ONLY.has(id);
}
