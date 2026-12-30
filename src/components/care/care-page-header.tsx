"use client";

import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { PageCustomizeButton } from "@/components/ui/page-customize";
import { PageHeader } from "@/components/ui/page-header";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import type { CareAddKind } from "@/lib/care/add-kinds";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The Care page's one header, the same on every tab: the title, the wrench
 * with the page's settings and "Add". "Add" opens the one thing the tab adds,
 * or a menu where the tab adds two (`careAddKinds`). The page draws this, not
 * the tab, so nothing above the view switch moves on a switch.
 */
export function CarePageHeader({
  addKinds,
  onAdd,
  onCustomize,
}: {
  addKinds: readonly CareAddKind[];
  onAdd: (kind: CareAddKind) => void;
  onCustomize: () => void;
}) {
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  return (
    <PageHeader
      title={t("measurementReminders.sectionTitle")}
      actions={
        <>
          {/* The page's settings are the caller's, not the record's, so no
              grant reaches them. */}
          {!inSharedRecord && <PageCustomizeButton onClick={onCustomize} />}
          {addKinds.length === 1 ? (
            <Button
              type="button"
              className="min-h-11 shrink-0 sm:min-h-9"
              data-slot="care-add"
              onClick={() => onAdd(addKinds[0])}
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              {t("common.add")}
            </Button>
          ) : addKinds.length > 1 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  className="min-h-11 shrink-0 sm:min-h-9"
                  data-slot="care-add"
                >
                  <Plus className="h-4 w-4" aria-hidden="true" />
                  {t("common.add")}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" data-slot="care-add-menu">
                {addKinds.map((kind) => (
                  <DropdownMenuItem
                    key={kind}
                    data-slot={`care-add-${kind}`}
                    onSelect={() => onAdd(kind)}
                  >
                    {kind === "visit"
                      ? t("encounters.add")
                      : kind === "series"
                        ? t("treatmentSeries.add")
                        : kind === "procedure"
                          ? t("encounters.procedures.add")
                          : t("common.add")}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </>
      }
    />
  );
}
