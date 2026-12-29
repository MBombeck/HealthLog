"use client";

import type * as React from "react";

import {
  FilterBar,
  FilterBarDateRange,
  FilterBarSearch,
  FilterBarSelect,
  type FilterBarSelectOption,
} from "@/components/ui/filter-bar";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { labSourceLabelKey } from "@/lib/i18n/source-labels";
import {
  isModuleGroupBy,
  type ModuleGroupBy,
} from "@/lib/settings/module-list-layout";
import {
  isLabStatusFilter,
  type LabListFilters,
  type LabStatusFilter,
} from "./lab-list-filters";
import type { LabOverviewCategoryDto } from "./types";

export interface LabFilterRailProps {
  filters: LabListFilters;
  searchDraft: string;
  onSearchChange: (value: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  onStatusChange: (status: LabStatusFilter | "ALL") => void;
  onCategoryChange: (category: string) => void;
  onSourceChange: (source: string) => void;
  onFromDayChange: (from: string) => void;
  onToDayChange: (to: string) => void;
  onResetFilters: () => void;
  isFiltered: boolean;
  categories?: LabOverviewCategoryDto[] | null;
  /** The sources the markers' newest readings carry, in display order. */
  sources?: readonly string[];
  total?: number;
  /**
   * The list's grouping, the same saved choice as Settings › Arrangement ›
   * Lab values. Absent hides the pill: the list passes it only when there
   * is something to group, or when grouping is on and needs a way off.
   */
  grouping?: {
    value: ModuleGroupBy;
    onChange: (value: ModuleGroupBy) => void;
  };
}

export function LabFilterRail({
  filters,
  searchDraft,
  onSearchChange,
  searchInputRef,
  onStatusChange,
  onCategoryChange,
  onSourceChange,
  onFromDayChange,
  onToDayChange,
  onResetFilters,
  isFiltered,
  categories,
  sources,
  total,
  grouping,
}: LabFilterRailProps) {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();

  const statusOptions: FilterBarSelectOption[] = [
    { value: "abnormal", label: t("labs.filter.statusAbnormal") },
    { value: "in-range", label: t("labs.range.inRange") },
    { value: "below", label: t("labs.range.below") },
    { value: "above", label: t("labs.range.above") },
  ];

  // The server's categories in the server's order, so the pill follows the
  // saved category order. One category is nothing to choose between, unless
  // a link already filters by it and the pill is the way to clear it.
  const categoryOptions: FilterBarSelectOption[] = (categories ?? []).map(
    (c) => ({
      value: c.key,
      label: c.label,
    }),
  );

  // Like the categories: one source is nothing to choose between, unless a
  // link already filters by it and the pill is the way to clear it.
  const sourceOptions: FilterBarSelectOption[] = (sources ?? []).flatMap(
    (source) => {
      const key = labSourceLabelKey(source);
      return key ? [{ value: source, label: t(key) }] : [];
    },
  );

  return (
    <div data-slot="lab-filter-rail">
      <FilterBar
        isFiltered={isFiltered}
        onReset={onResetFilters}
        total={total}
        count={
          total !== undefined
            ? tCount("labs.filter.markerCount", total, {
                count: fmt.integer(total),
              })
            : undefined
        }
        search={
          <FilterBarSearch
            inputRef={searchInputRef}
            value={searchDraft}
            onChange={onSearchChange}
            placeholder={t("labs.filter.searchPlaceholder")}
            label={t("labs.filter.searchLabel")}
            shortcut
          />
        }
      >
        <FilterBarDateRange
          label={t("labs.filter.lastMeasured")}
          from={filters.fromDay ?? ""}
          to={filters.toDay ?? ""}
          onFromChange={onFromDayChange}
          onToChange={onToDayChange}
          idPrefix="labs-filter-date"
        />

        <FilterBarSelect
          label={t("labs.filter.statusLabel")}
          value={filters.status ?? "ALL"}
          onValueChange={(val) => {
            if (isLabStatusFilter(val)) onStatusChange(val);
          }}
          options={statusOptions}
          allValue="ALL"
          allLabel={t("labs.filter.statusAll")}
        />

        {(categoryOptions.length > 1 || filters.category) && (
          <FilterBarSelect
            label={t("labs.filter.categoryLabel")}
            value={filters.category ?? "ALL"}
            onValueChange={onCategoryChange}
            options={categoryOptions}
            allValue="ALL"
            allLabel={t("labs.filter.categoryAll")}
          />
        )}
        {(sourceOptions.length > 1 || filters.source) && (
          <FilterBarSelect
            label={t("dataList.sourceLabel")}
            value={filters.source ?? "ALL"}
            onValueChange={onSourceChange}
            options={sourceOptions}
            allValue="ALL"
            allLabel={t("dataList.allSources")}
          />
        )}
        {/* A view choice, not a filter: reset leaves it alone, and it is
              written to the account like the setting it mirrors. */}
        {grouping && (
          <FilterBarSelect
            label={t("labs.groups.label")}
            value={grouping.value}
            onValueChange={(val) => {
              if (isModuleGroupBy(val)) grouping.onChange(val);
            }}
            options={[{ value: "category", label: t("labs.groups.category") }]}
            allValue="none"
            allLabel={t("labs.groups.none")}
          />
        )}
      </FilterBar>
    </div>
  );
}
