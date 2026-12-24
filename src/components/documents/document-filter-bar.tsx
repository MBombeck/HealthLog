"use client";

/**
 * The vault's sticky filter rail, in the shared filter language
 * (`ui/filter-bar.tsx`): the debounced title/filename search, then four
 * pills — type (several at once, OR inside the facet), condition (episodes
 * that actually carry links), procedure (procedures and surgeries that
 * actually carry links) and year (years present in the corpus) — and the one
 * reset. The corpus-backfill prompt rides its own line below, only while some
 * documents remain un-indexed.
 *
 * Purely presentational — the filter state lives in the page URL and is
 * owned by `documents-view.tsx`; this bar only renders the controls. It
 * sticks below the top edge inside the shell's scroll container (sticky,
 * translucent background, border-b — no viewport-height tricks).
 */
import type { RefObject } from "react";

import { Button } from "@/components/ui/button";
import {
  FilterBar,
  FilterBarMultiSelect,
  FilterBarSearch,
  FilterBarSelect,
} from "@/components/ui/filter-bar";
import { useTranslations } from "@/lib/i18n/context";
import type { InboundDocumentKindValue } from "@/lib/validations/inbound-documents";
import { DOCUMENT_KIND_ICONS, DOCUMENT_KIND_ORDER } from "./document-kind-meta";
import type { ProcedureFilterChoice } from "./vault-utils";

/** The "no filter" value of the single-choice pills. */
const ALL = "ALL";

export interface ConditionChip {
  episodeId: string;
  name: string;
}

export function DocumentFilterBar({
  searchValue,
  onSearchChange,
  searchInputRef,
  activeKinds,
  onToggleKind,
  conditionChips,
  activeEpisodeId,
  onToggleEpisode,
  procedureChips,
  activeEncounterId,
  onToggleEncounter,
  years,
  activeYear,
  onToggleYear,
  activeCount,
  onClearAll,
  showIndexAll = false,
  indexAllPending = false,
  onIndexAll,
}: {
  searchValue: string;
  onSearchChange: (value: string) => void;
  /** Focused by the page-level `/` shortcut. */
  searchInputRef: RefObject<HTMLInputElement | null>;
  activeKinds: ReadonlySet<InboundDocumentKindValue>;
  /** `null` clears every kind. */
  onToggleKind: (kind: InboundDocumentKindValue | null) => void;
  conditionChips: ConditionChip[];
  activeEpisodeId: string | undefined;
  onToggleEpisode: (episodeId: string) => void;
  procedureChips: ProcedureFilterChoice[];
  activeEncounterId: string | undefined;
  onToggleEncounter: (encounterId: string) => void;
  years: number[];
  activeYear: number | undefined;
  onToggleYear: (year: number) => void;
  activeCount: number;
  onClearAll: () => void;
  /** Some documents are not yet indexed — offer the corpus backfill. */
  showIndexAll?: boolean;
  indexAllPending?: boolean;
  onIndexAll?: () => void;
}) {
  const { t } = useTranslations();

  const kindCount = activeKinds.size;
  const typeLabel =
    kindCount === 1
      ? t(`documents.kind.${[...activeKinds][0]}`)
      : t("documents.filter.typeCount", { count: kindCount });

  // A filtered visit that is not a choice here (a routine visit reached from
  // its own row) leaves the pill at rest rather than showing its id.
  const conditionValue = conditionChips.some(
    (chip) => chip.episodeId === activeEpisodeId,
  )
    ? activeEpisodeId!
    : ALL;
  const procedureValue = procedureChips.some(
    (chip) => chip.encounterId === activeEncounterId,
  )
    ? activeEncounterId!
    : ALL;
  const yearValue =
    activeYear !== undefined && years.includes(activeYear)
      ? String(activeYear)
      : ALL;

  return (
    <div
      data-slot="document-filter-bar"
      className="bg-background/95 border-border sticky top-0 z-10 -mx-4 border-b px-4 pt-1 pb-3 backdrop-blur md:-mx-6 md:px-6"
    >
      <FilterBar
        isFiltered={activeCount > 0}
        onReset={onClearAll}
        search={
          <FilterBarSearch
            inputRef={searchInputRef}
            value={searchValue}
            onChange={onSearchChange}
            placeholder={t("documents.filter.searchPlaceholder")}
            label={t("documents.filter.searchLabel")}
            shortcut
          />
        }
      >
        <FilterBarMultiSelect
          slot="document-type-filter"
          label={t("documents.filter.typeGroup")}
          values={activeKinds}
          onToggle={(kind) => onToggleKind(kind as InboundDocumentKindValue)}
          onClear={() => onToggleKind(null)}
          valueLabel={typeLabel}
          options={DOCUMENT_KIND_ORDER.map((kind) => {
            const Icon = DOCUMENT_KIND_ICONS[kind];
            return {
              value: kind,
              label: t(`documents.kind.${kind}`),
              icon: <Icon className="size-4" aria-hidden />,
            };
          })}
        />

        {conditionChips.length > 0 ? (
          <FilterBarSelect
            slot="document-condition-filter"
            label={t("documents.filter.conditionGroup")}
            value={conditionValue}
            onValueChange={(next) =>
              onToggleEpisode(next === ALL ? conditionValue : next)
            }
            options={conditionChips.map((chip) => ({
              value: chip.episodeId,
              label: chip.name,
            }))}
            allValue={ALL}
            allLabel={t("documents.filter.conditionAll")}
          />
        ) : null}

        {procedureChips.length > 0 ? (
          <FilterBarSelect
            slot="document-procedure-filter"
            label={t("documents.filter.procedureGroup")}
            value={procedureValue}
            onValueChange={(next) =>
              onToggleEncounter(next === ALL ? procedureValue : next)
            }
            options={procedureChips.map((chip) => ({
              value: chip.encounterId,
              label: chip.name,
              detail: chip.detail,
            }))}
            allValue={ALL}
            allLabel={t("documents.filter.procedureAll")}
          />
        ) : null}

        {years.length > 0 ? (
          <FilterBarSelect
            slot="document-year-filter"
            label={t("documents.filter.yearGroup")}
            value={yearValue}
            onValueChange={(next) =>
              onToggleYear(next === ALL ? Number(yearValue) : Number(next))
            }
            options={years.map((year) => ({
              value: String(year),
              label: String(year),
            }))}
            allValue={ALL}
            allLabel={t("documents.filter.yearAll")}
          />
        ) : null}
      </FilterBar>

      {showIndexAll ? (
        <div
          data-slot="content-search-hint"
          className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs"
        >
          <Button
            type="button"
            variant="link"
            size="sm"
            data-slot="content-index-all"
            onClick={onIndexAll}
            disabled={indexAllPending}
            className="text-primary h-auto p-0 text-xs"
          >
            {indexAllPending
              ? t("documents.contentIndex.indexAllPending")
              : t("documents.contentIndex.indexAll")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
