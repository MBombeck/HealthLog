"use client";

/**
 * The pages a module's own settings live on: `/settings/modules/<id>`.
 *
 * Settings > Arrangement holds order and view only. What a module needs
 * beyond that (the biomarker catalog and on-device text recognition for
 * labs, the mood tags, the medicine registry the leaflet search opens and the
 * injection sites a medication rotation leaves out)
 * lives on the module's page under Modules, reached from the module's row in
 * Settings > Modules and from the wrench on the module's own page. Each page
 * links to the module's arrangement page and back.
 *
 * Every page is gated on its module through the surface map
 * (`settings-module:<id>`), fail-open like the rest of Settings.
 */

import dynamic from "next/dynamic";
import { ArrowUpDown } from "lucide-react";

import { SettingsLinkRowsCard } from "@/components/settings/_link-rows-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import type { ModuleSettingsPageId } from "./module-settings-page-ids";

/** A card's place while its chunk loads. */
function CardLoading() {
  return <Skeleton className="h-64 w-full rounded-xl" />;
}

// One module's page shows one module's cards, so each set is a chunk of its
// own instead of all three on every module page's first load.
const LabsModuleSettings = dynamic(
  () =>
    import("@/components/labs/labs-settings").then((m) => m.LabsModuleSettings),
  { loading: CardLoading },
);
const InjectionSitesCard = dynamic(
  () =>
    import("@/components/settings/injection-sites-card").then(
      (m) => m.InjectionSitesCard,
    ),
  { loading: CardLoading },
);
const MedicineRegistryCard = dynamic(
  () =>
    import("@/components/settings/medicine-registry-card").then(
      (m) => m.MedicineRegistryCard,
    ),
  { loading: CardLoading },
);
const MoodSection = dynamic(
  () => import("@/components/settings/mood-section").then((m) => m.MoodSection),
  { loading: CardLoading },
);

/** The row pointing at the module's order-and-view page under Arrangement. */
function ArrangementLinkCard({ id }: { id: ModuleSettingsPageId }) {
  const { t } = useTranslations();
  return (
    <SettingsLinkRowsCard
      data-slot="module-settings-arrangement-link"
      links={[
        {
          href: `/settings/layout/${id}`,
          icon: ArrowUpDown,
          label: t("settings.sections.modules.pages.arrangementTitle"),
        },
      ]}
    />
  );
}

function MedicationsModulePage() {
  const { isAuthenticated } = useAuth();
  return (
    <div className="space-y-4">
      {/* #1430 — where "Find leaflet" searches; independent of language. */}
      <MedicineRegistryCard isAuthenticated={isAuthenticated} />
      <InjectionSitesCard isAuthenticated={isAuthenticated} />
      <ArrangementLinkCard id="medications" />
    </div>
  );
}

function LabsModulePage() {
  return (
    <div className="space-y-4">
      <LabsModuleSettings />
      <ArrangementLinkCard id="labs" />
    </div>
  );
}

function MoodModulePage() {
  return <MoodSection />;
}

export const MODULE_SETTINGS_PAGE_BODIES: Record<
  ModuleSettingsPageId,
  () => React.JSX.Element
> = {
  medications: MedicationsModulePage,
  mood: MoodModulePage,
  labs: LabsModulePage,
};

export function ModuleSettingsPageBody({ id }: { id: ModuleSettingsPageId }) {
  const Body = MODULE_SETTINGS_PAGE_BODIES[id];
  return <Body />;
}
