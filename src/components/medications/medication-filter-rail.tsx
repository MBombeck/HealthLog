"use client";

import type * as React from "react";

import {
  FilterBar,
  FilterBarDateRange,
  FilterBarSearch,
  FilterBarSelect,
  type FilterBarSelectOption,
} from "@/components/ui/filter-bar";
import { ComplianceInfoTip } from "@/components/medications/card-parts/compliance-info-tip";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { ALL_MEDICATION_CATEGORIES } from "@/lib/medications/category-filter";

export interface MedicationFilterRailProps {
  searchText: string;
  onSearchChange: (value: string) => void;
  searchInputRef: React.RefObject<HTMLInputElement | null>;
  category: string;
  onCategoryChange: (category: string) => void;
  categoryOptions: FilterBarSelectOption[];
  canManageCategories?: boolean;
  onOpenManageCategories?: () => void;
  showCategoryFilter?: boolean;
  fromDay: string;
  toDay: string;
  onFromDayChange: (from: string) => void;
  onToDayChange: (to: string) => void;
  onResetFilters: () => void;
  isFiltered: boolean;
  total?: number;
}

export function MedicationFilterRail({
  searchText,
  onSearchChange,
  searchInputRef,
  category,
  onCategoryChange,
  categoryOptions,
  canManageCategories = false,
  onOpenManageCategories,
  showCategoryFilter = true,
  fromDay,
  toDay,
  onFromDayChange,
  onToDayChange,
  onResetFilters,
  isFiltered,
  total,
}: MedicationFilterRailProps) {
  const { t, tCount } = useTranslations();
  const fmt = useFormatters();
  const isReversed = fromDay !== "" && toDay !== "" && fromDay > toDay;

  return (
    <div data-slot="medication-filter-rail">
      <FilterBar
        isFiltered={isFiltered}
        onReset={onResetFilters}
        total={total}
        count={
          total !== undefined ? (
            // What the adherence on every row below means, said once. Beside
            // the page title it wrapped onto a line of its own on a phone.
            <span className="inline-flex items-center gap-2">
              {tCount("medications.filter.count", total, {
                count: fmt.integer(total),
              })}
              <ComplianceInfoTip />
            </span>
          ) : undefined
        }
        search={
          <FilterBarSearch
            inputRef={searchInputRef}
            value={searchText}
            onChange={onSearchChange}
            placeholder={t("medications.filter.searchPlaceholder")}
            label={t("medications.filter.searchLabel")}
            shortcut
          />
        }
      >
        <FilterBarDateRange
          label={t("medications.filter.treatmentPeriod")}
          from={fromDay}
          to={toDay}
          onFromChange={onFromDayChange}
          onToChange={onToDayChange}
          idPrefix="medications-filter-date"
        />

        {showCategoryFilter && (
          // Managing the categories is the menu's last item, behind a
          // divider, so it cannot read as a category of its own.
          <FilterBarSelect
            label={t("medications.category.filter.label")}
            value={category}
            onValueChange={onCategoryChange}
            options={categoryOptions}
            allValue={ALL_MEDICATION_CATEGORIES}
            allLabel={t("medications.category.filter.all")}
            action={
              canManageCategories && onOpenManageCategories
                ? {
                    label: t("medications.category.custom.manageAction"),
                    onSelect: onOpenManageCategories,
                    slot: "medication-categories-manage",
                  }
                : undefined
            }
          />
        )}
      </FilterBar>
      {isReversed && (
        <p
          role="alert"
          data-slot="medication-filter-date-error"
          className="text-destructive mt-2 text-xs font-medium"
        >
          {t("medications.course.error.invalidRange")}
        </p>
      )}
    </div>
  );
}
