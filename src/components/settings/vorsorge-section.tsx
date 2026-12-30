"use client";

/**
 * Settings > Arrangement > Check-ups: the view and the order of the list.
 *
 * Preventive-care reminders are not a toggleable module, so this entry carries
 * no `moduleGate`. The reminder switches, the care calendar and the country of
 * the recommended check-ups are rows of the page's own wrench sheet
 * (`care-customize-sheet.tsx`).
 */

import { VorsorgeSettings } from "@/components/measurement-reminders/vorsorge-settings";

export function VorsorgeSection() {
  return <VorsorgeSettings />;
}
