"use client";

import {
  ModuleTurnOnButton,
  useModuleOffState,
} from "@/components/layout/module-disabled-notice";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { useTranslations } from "@/lib/i18n/context";
import { moduleForMeasurementType } from "@/lib/modules/measurement-scope";
import { MODULE_REGISTRY, type ModuleKey } from "@/lib/modules/registry";
import type { MeasurementType } from "@/generated/prisma/client";

/** The pseudo-types a source's freshness list carries beside the metrics. */
const PSEUDO_TYPE_MODULE: Readonly<Record<string, ModuleKey>> = {
  WORKOUTS: "workouts",
  MEDICATION_DOSE: "medications",
  CYCLE_DAYS: "cycle",
};

/** The areas that show what an import or a connection brought. */
export function modulesOfTypes(types: readonly string[]): ModuleKey[] {
  const out = new Set<ModuleKey>();
  for (const type of types) {
    const key =
      PSEUDO_TYPE_MODULE[type] ??
      moduleForMeasurementType(type as MeasurementType);
    if (key) out.add(key);
  }
  return [...out];
}

/** The rows of `AreaOffRows`, with the type map they need. */
export function AreaOffList({
  types,
  modules,
}: {
  types: readonly string[];
  modules: readonly ModuleKey[];
}) {
  const { t } = useTranslations();
  const isOff = useModuleOffState();
  const off = [...new Set([...modules, ...modulesOfTypes(types)])].filter(
    isOff,
  );
  if (off.length === 0) return null;
  return (
    <ListGroup data-slot="area-off-rows">
      {off.map((key) => (
        <ListItem
          key={key}
          data-module={key}
          title={t("moduleOff.disabled.title", {
            module: t(MODULE_REGISTRY[key].labelKey),
          })}
          trailing={<ModuleTurnOnButton moduleKey={key} variant="outline" />}
        />
      ))}
    </ListGroup>
  );
}
