/**
 * Emergency ("Notfalldaten") facts for the report's page-one section: the
 * emergency card's view, read by the card's own loader. The card decides what
 * counts as a current allergy, an ongoing condition and a current medication;
 * this module decides only which items the report may carry.
 *
 * The sheet describes the person on the day it is made, not the report's
 * window: it is read in an acute situation, so a drug paused last week is not
 * on it even when the medication list of the window names it. It carries that
 * day (`asOf`).
 */
import type { DoctorReportData } from "@/lib/doctor-report-types";
import { loadEmergencyCard } from "@/lib/emergency-card/card-data";
import type { EmergencyCardField } from "@/lib/emergency-card/field-constants";
import {
  emergencyProfileHasContent,
  readEmergencyProfile,
} from "@/lib/profile/emergency-profile";
import { userDayKey } from "@/lib/tz/format";

import type { ReportGate } from "./selection-gate";

/** The items the EMERGENCY leaf itself releases. */
const PROFILE_FIELDS: readonly EmergencyCardField[] = [
  "BLOOD_TYPE",
  "IMPLANTS",
  "CONTACTS",
  "ADVANCE_DIRECTIVE",
  "ORGAN_DONOR",
  "NOTE",
];

/**
 * The caller owns the EMERGENCY leaf, so reaching this function means it was
 * admitted. Null when the emergency profile holds nothing worth surfacing, so
 * the PDF emits no page over a profile the person never filled in.
 *
 * The three items that come from other leaves are asked for only when their
 * own leaf is admitted, and "not recorded" is said only where the whole
 * answer was read: a condition list read from one of its two sources and
 * found empty is left out, because the other source may hold one.
 */
export async function loadReportEmergency(
  userId: string,
  timezone: string,
  gate: ReportGate,
  now: Date = new Date(),
): Promise<NonNullable<DoctorReportData["emergency"]> | null> {
  if (!emergencyProfileHasContent(await readEmergencyProfile(userId))) {
    return null;
  }

  const episodes = gate.admits("ILLNESS_EPISODES");
  const written = gate.admits("ANAMNESIS");
  const fields: EmergencyCardField[] = [...PROFILE_FIELDS];
  if (gate.admits("ALLERGIES")) fields.push("ALLERGIES");
  if (gate.admits("MEDICATION_LIST")) fields.push("MEDICATIONS");
  if (episodes || written) fields.push("CONDITIONS");

  const view = await loadEmergencyCard(
    userId,
    userDayKey(now, timezone),
    fields,
    { conditionSources: { episodes, written }, listCap: null },
  );
  const saysSomething = (field: EmergencyCardField, value: unknown) =>
    value !== null || (view.unreadable ?? []).includes(field);
  return {
    ...view,
    fields: view.fields.filter((field) => {
      if (field === "CONDITIONS") {
        return (episodes && written) || saysSomething(field, view.conditions);
      }
      // A note nobody wrote is no finding; the sheet never named it.
      if (field === "NOTE") return saysSomething(field, view.note);
      return true;
    }),
  };
}
