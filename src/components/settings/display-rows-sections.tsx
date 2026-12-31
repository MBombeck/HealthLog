"use client";

/**
 * The Arrangement pages of the modules whose display choices are plain rows.
 * They mount the very rows the module's own wrench sheet shows.
 */

import { ArrangementChoicesCard } from "@/components/settings/arrangement-cards";
import { VaccinationViewRow } from "@/components/vaccinations/vaccination-view-row";
import { WorkoutsDisplayRows } from "@/components/workouts/workouts-display-rows";

export function WorkoutsArrangementSection() {
  return (
    <ArrangementChoicesCard data-slot="workouts-layout-settings">
      <WorkoutsDisplayRows />
    </ArrangementChoicesCard>
  );
}

export function VaccinationsArrangementSection() {
  return (
    <ArrangementChoicesCard data-slot="vaccinations-layout-settings">
      <VaccinationViewRow />
    </ArrangementChoicesCard>
  );
}
