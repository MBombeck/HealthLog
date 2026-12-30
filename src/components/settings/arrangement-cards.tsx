"use client";

/**
 * What an Arrangement page (`/settings/layout/<module>`) is built from. Every
 * editor has the same shape: one card with a row per choice (view, sort,
 * grouping, what starts open), then a card per order set by hand (of the
 * categories, of the entries). A list leaves out what it does not have.
 */

import { Layers, ListOrdered } from "lucide-react";

import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ChoiceRow } from "@/components/ui/choice-row";
import { SettingRows } from "@/components/ui/setting-row";
import { Skeleton } from "@/components/ui/skeleton";
import { useTranslations } from "@/lib/i18n/context";
import type {
  ModuleGroupBy,
  ModuleGroupsOpen,
  ModuleListView,
} from "@/lib/settings/module-list-layout";

/** The page's choices, the rows of one card named after its module. */
export function ArrangementChoicesCard({
  children,
  ...props
}: Omit<React.ComponentProps<typeof SettingsCard>, "flush" | "as">) {
  const { t } = useTranslations();
  return (
    <SettingsCard
      as="section"
      flush
      aria-label={t("pageCustomize.group.display")}
      {...props}
    >
      <SettingRows>{children}</SettingRows>
    </SettingsCard>
  );
}

/** Cards or the compact list. */
export function ModuleViewRow({
  id,
  view,
  onChange,
}: {
  id: string;
  view: ModuleListView;
  onChange: (view: ModuleListView) => void;
}) {
  const { t } = useTranslations();
  return (
    <ChoiceRow
      id={id}
      label={t("moduleList.viewHeading")}
      value={view}
      onChange={onChange}
      options={[
        { value: "cards", label: t("moduleList.viewCards") },
        { value: "list", label: t("moduleList.viewList") },
      ]}
    />
  );
}

/**
 * Categories on or off, and which of them start open. The second choice only
 * shows while categories are on; it means nothing for a flat list.
 */
export function GroupingRows({
  list,
  groupBy,
  groupsOpen,
  onGroupBy,
  onGroupsOpen,
}: {
  /** Whose words the choices use, and the prefix of the selects' ids. */
  list: "labs" | "medications";
  groupBy: ModuleGroupBy;
  groupsOpen: ModuleGroupsOpen;
  onGroupBy: (value: ModuleGroupBy) => void;
  onGroupsOpen: (value: ModuleGroupsOpen) => void;
}) {
  const { t } = useTranslations();
  return (
    <>
      <ChoiceRow
        id={`${list}-group-by`}
        label={t(`${list}.groups.label`)}
        value={groupBy}
        onChange={onGroupBy}
        options={[
          { value: "none", label: t(`${list}.groups.none`) },
          { value: "category", label: t(`${list}.groups.category`) },
        ]}
      />
      {groupBy === "category" ? (
        <ChoiceRow
          id={`${list}-groups-open`}
          label={t(`${list}.groups.openLabel`)}
          value={groupsOpen}
          onChange={onGroupsOpen}
          options={[
            { value: "expanded", label: t(`${list}.groups.openExpanded`) },
            { value: "flagged", label: t(`${list}.groups.openFlagged`) },
            { value: "collapsed", label: t(`${list}.groups.openCollapsed`) },
          ]}
        />
      ) : null}
    </>
  );
}

/** An order set by hand: of the entries, or of the list's categories. */
export function ArrangementOrderCard({
  id,
  categoriesOf,
  loading = false,
  error,
  onRetry,
  children,
}: {
  id: string;
  /** The card orders this list's categories instead of its entries. */
  categoriesOf?: "labs" | "medications";
  loading?: boolean;
  error?: unknown;
  onRetry?: () => void;
  /** The order editor. */
  children: React.ReactNode;
}) {
  const { t } = useTranslations();
  return (
    <SettingsCard id={id} className="scroll-mt-28">
      <SettingsCardHeader
        icon={categoriesOf ? Layers : ListOrdered}
        title={
          categoriesOf
            ? t(`${categoriesOf}.groups.orderHeading`)
            : t("moduleList.reorder.heading")
        }
      />
      {loading ? (
        // Row-shaped placeholders, so the card moves less when the list
        // arrives.
        <div
          className="space-y-2"
          role="status"
          aria-label={t("common.loading")}
        >
          {Array.from({ length: 3 }, (_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : error && onRetry ? (
        <QueryErrorRow
          error={error}
          inset
          slot={`${id}-error`}
          onRetry={onRetry}
        />
      ) : (
        children
      )}
    </SettingsCard>
  );
}
