"use client";

import type { ComponentProps } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { ListHeading } from "@/components/ui/list-row";
import { Skeleton } from "@/components/ui/skeleton";
import { MedicationComplianceSkeleton } from "@/components/medications/card-parts/medication-compliance-bars";
import { MedicationCard } from "@/components/medications/medication-card";
import { DoseWords } from "@/components/medications/dose-words";
import { Glp1MedicationCard } from "@/components/medications/glp1-medication-card";
import {
  MedicationGroupHeader,
  type MedicationGroup,
} from "@/components/medications/medication-list-groups";
import type { MedicationGroupBy } from "@/lib/medication-list-layout";
import { cn } from "@/lib/utils";

/**
 * Loading placeholder for one medication card: the card's own shell and line
 * heights, so the list does not move when the medications arrive.
 */
export function MedicationCardSkeleton() {
  return (
    <Card className="h-full gap-3 md:gap-3" aria-hidden="true">
      <div className="flex items-start justify-between gap-2 px-4 md:px-6">
        <div className="space-y-1">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-5 w-20" />
        </div>
        <Skeleton className="size-8 rounded-md" />
      </div>
      <CardContent className="space-y-3.5">
        <Skeleton className="h-5 w-full" />
        <Skeleton className="h-5 w-full" />
        <MedicationComplianceSkeleton />
        <div className="flex gap-2">
          <Skeleton className="desk:h-control h-11 flex-1" />
          <Skeleton className="desk:h-control h-11 flex-1" />
        </div>
      </CardContent>
    </Card>
  );
}

type CardMedication = ComponentProps<typeof MedicationCard>["medication"] &
  ComponentProps<typeof Glp1MedicationCard>["medication"];

export interface MedicationCardsViewProps<T extends CardMedication> {
  activeMeds: readonly T[];
  inactiveMeds: readonly T[];
  activeGroups: MedicationGroup<T>[];
  inactiveGroups: MedicationGroup<T>[];
  groupBy: MedicationGroupBy;
  highlightId: string | null;
  isOpen: (group: MedicationGroup<T>) => boolean;
  toggle: (group: MedicationGroup<T>) => void;
  openEdit: (med: T) => void;
  openHistory: (med: T) => void;
  inactiveLabel: string;
}

export function MedicationCardsView<T extends CardMedication>({
  activeMeds,
  inactiveMeds,
  activeGroups,
  inactiveGroups,
  groupBy,
  highlightId,
  isOpen,
  toggle,
  openEdit,
  openHistory,
  inactiveLabel,
}: MedicationCardsViewProps<T>) {
  const renderCard = (med: T) =>
    med.treatmentClass === "GLP1" && !med.asNeeded ? (
      <Glp1MedicationCard
        key={med.id}
        medication={med}
        onEdit={() => openEdit(med)}
        onOpenHistory={() => openHistory(med)}
        highlighted={highlightId === med.id}
      />
    ) : (
      <DoseWords key={med.id} deliveryForm={med.deliveryForm}>
        <MedicationCard
          medication={med}
          onEdit={() => openEdit(med)}
          onOpenHistory={() => openHistory(med)}
          highlighted={highlightId === med.id}
        />
      </DoseWords>
    );

  const renderGroups = (
    groups: MedicationGroup<T>[],
    section: "active" | "inactive",
  ) =>
    groups.map((group) => {
      const open = isOpen(group);
      const panelId = `med-group-${section}-${group.category.key}`;
      return (
        <section key={group.category.key} className="space-y-3">
          <MedicationGroupHeader
            category={group.category}
            count={group.medications.length}
            open={open}
            onToggle={() => toggle(group)}
            panelId={panelId}
            headingLevel={section === "inactive" ? "h3" : "h2"}
          />
          <div
            id={panelId}
            hidden={!open}
            className={cn("card-grid-2 grid gap-4", !open && "hidden")}
          >
            {open && group.medications.map(renderCard)}
          </div>
        </section>
      );
    });

  if (groupBy === "category") {
    return (
      <div className="space-y-6">
        {activeGroups.length > 0 && (
          <div className="space-y-4">
            {renderGroups(activeGroups, "active")}
          </div>
        )}
        {inactiveGroups.length > 0 && (
          <div className="space-y-3">
            <ListHeading title={inactiveLabel} count={inactiveMeds.length} />
            {renderGroups(inactiveGroups, "inactive")}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {activeMeds.length > 0 && (
        <div className="space-y-3.5">
          <div className="card-grid-2 grid gap-4">
            {activeMeds.map(renderCard)}
          </div>
        </div>
      )}

      {inactiveMeds.length > 0 && (
        <div className="space-y-3">
          <ListHeading title={inactiveLabel} count={inactiveMeds.length} />
          <div className="card-grid-2 grid gap-4">
            {inactiveMeds.map(renderCard)}
          </div>
        </div>
      )}
    </div>
  );
}
