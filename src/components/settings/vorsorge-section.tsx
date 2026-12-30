"use client";

/**
 * Settings > Arrangement > Check-ups: the view, whose recommendations are
 * listed, and the order.
 *
 * Preventive-care reminders are not a toggleable module, so this entry carries
 * no `moduleGate`. The reminder switches and the care calendar are rows of the
 * page's own wrench sheet (`care-customize-sheet.tsx`).
 */

import { VorsorgeSettings } from "@/components/measurement-reminders/vorsorge-settings";

export function VorsorgeSection() {
  return <VorsorgeSettings />;
}
