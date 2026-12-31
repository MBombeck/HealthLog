/**
 * Medications in the record search: what one row offers the matcher, its name
 * and its dose.
 */
import type { Prisma } from "@/generated/prisma/client";
import { recordHref } from "@/lib/links/hrefs";
import { namedDose } from "@/lib/medications/dose-units";

import { WEIGHT, type SearchCandidate } from "./match";

export const MEDICATION_SEARCH_SELECT = {
  id: true,
  name: true,
  dose: true,
  createdAt: true,
} as const satisfies Prisma.MedicationSelect;

type MedicationSearchRow = Prisma.MedicationGetPayload<{
  select: typeof MEDICATION_SEARCH_SELECT;
}>;

/** One medication as a search candidate; whether it is a hit is the caller's. */
export function medicationCandidate(row: MedicationSearchRow): SearchCandidate {
  const path = recordHref("medication", row.id);
  return {
    id: `medication:${row.id}`,
    title: row.name,
    url: path,
    kindOrder: 0,
    date: row.createdAt.getTime(),
    fields: [
      { text: row.name, weight: WEIGHT.primary },
      { text: row.dose, weight: WEIGHT.secondary },
    ],
    hit: {
      kind: "medication",
      recordId: row.id,
      title: row.name,
      context: [namedDose(row.dose.trim())].filter((d) => d !== null),
      day: null,
      path,
    },
  };
}
