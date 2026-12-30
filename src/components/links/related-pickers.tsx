"use client";

/**
 * The pickers that file the relation links of a record (`related-records.tsx`),
 * one per kind. Their own module, so a page loads them when one is opened.
 */
import { formatDose } from "@/lib/medications/format-dose";
import { useQuery } from "@tanstack/react-query";
import {
  Activity,
  CalendarDays,
  FolderOpen,
  Pill,
  Syringe,
} from "lucide-react";

import {
  EntityLinkPicker,
  serverPagingFrom,
  type EntityLinkOption,
} from "@/components/links/entity-link-picker";
import { useVaultDocumentOptions } from "@/components/links/vault-document-options";
import { useCalendarDate } from "@/hooks/use-calendar-date";
import {
  pickerPivot,
  useLinkPickerPages,
} from "@/components/links/use-link-picker-pages";
import { fetchEpisodePage } from "@/components/encounters/encounter-link-pickers";
import { encounterKindText } from "@/components/encounters/encounter-labels";
import {
  fetchEncounterPage,
  recordOptions,
} from "@/components/documents/document-record-links";
import { useVaccinations } from "@/components/vaccinations/use-vaccinations";
import { apiGet } from "@/lib/api/api-fetch";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import type { EncounterDTO } from "@/lib/encounters/dto";
import type { IllnessEpisodeDTO } from "@/lib/illness/dto";
import { recordHref } from "@/lib/links/hrefs";
import type { RelatedLink } from "@/lib/links/related";
import type { EncounterKind } from "@/generated/prisma/client";
import { careVisitPath } from "@/lib/encounters/visit-links";

export type LinkableKind = Exclude<RelatedLink["kind"], "labResult">;

interface PickerProps {
  selected: string[];
  onChange: (ids: string[]) => void;
  anchor: string | null;
  known: EntityLinkOption[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

function ConditionPicker({
  selected,
  onChange,
  anchor,
  known,
  open,
  onOpenChange,
}: PickerProps) {
  const { t } = useTranslations();
  const format = useFormatters();
  const pages = useLinkPickerPages<IllnessEpisodeDTO>({
    enabled: true,
    pivot: pickerPivot(anchor),
    queryKey: queryKeys.illnessEpisodesPicker,
    fetchPage: fetchEpisodePage,
  });
  const options: EntityLinkOption[] = pages.items.map((episode) => ({
    id: episode.id,
    label: episode.label,
    dateLabel: episode.onsetAt ? format.date(episode.onsetAt) : null,
    href: recordHref("illness", episode.id),
  }));
  return (
    <EntityLinkPicker
      sheetOnly
      open={open}
      onOpenChange={onOpenChange}
      icon={Activity}
      title={t("links.related.pick.conditionEpisode")}
      slot="related-link-conditionEpisode"
      pending={pages.pending}
      error={pages.error}
      errorLabel={t("links.picker.loadError")}
      onRetry={pages.retry}
      selected={selected}
      onChange={onChange}
      options={options}
      server={serverPagingFrom(pages)}
      knownOptions={known}
      searchPlaceholder={t("links.picker.searchPlaceholder")}
      emptyLabel={t("links.related.nothingToOffer")}
    />
  );
}

function DocumentPicker({
  selected,
  onChange,
  anchor,
  known,
  open,
  onOpenChange,
}: PickerProps) {
  const { t } = useTranslations();
  const documents = useVaultDocumentOptions({ enabled: true, anchor });
  return (
    <EntityLinkPicker
      sheetOnly
      open={open}
      onOpenChange={onOpenChange}
      icon={FolderOpen}
      title={t("links.related.pick.document")}
      slot="related-link-document"
      pending={documents.pending}
      error={documents.error}
      errorLabel={t("links.picker.loadError")}
      onRetry={documents.retry}
      selected={selected}
      onChange={onChange}
      options={documents.options}
      server={documents.server}
      knownOptions={known}
      searchPlaceholder={t("links.picker.searchPlaceholder")}
      emptyLabel={t("links.related.nothingToOffer")}
    />
  );
}

function VisitPicker({
  selected,
  onChange,
  anchor,
  known,
  open,
  onOpenChange,
}: PickerProps) {
  const { t } = useTranslations();
  const format = useFormatters();
  const pages = useLinkPickerPages<EncounterDTO>({
    enabled: true,
    pivot: pickerPivot(anchor),
    queryKey: queryKeys.encounterPicker,
    fetchPage: fetchEncounterPage,
    serverSearch: false,
  });
  const options = recordOptions(
    [...pages.items]
      .sort((a, b) => b.occurredAt.localeCompare(a.occurredAt))
      .map((visit) => ({
        id: visit.id,
        label: encounterKindText(t, visit.kind as EncounterKind),
        meta: visit.practitioner?.name ?? null,
        occurredAt: visit.occurredAt,
        href: careVisitPath(visit.id),
      })),
    anchor,
    {
      suggested: t("links.picker.suggested"),
      date: (iso: string) => format.date(iso),
    },
  );
  return (
    <EntityLinkPicker
      sheetOnly
      open={open}
      onOpenChange={onOpenChange}
      icon={CalendarDays}
      title={t("links.related.pick.encounter")}
      slot="related-link-encounter"
      pending={pages.pending}
      error={pages.error}
      errorLabel={t("links.picker.loadError")}
      onRetry={pages.retry}
      selected={selected}
      onChange={onChange}
      options={options}
      server={serverPagingFrom(pages)}
      knownOptions={known}
      searchPlaceholder={t("links.picker.searchPlaceholder")}
      emptyLabel={t("links.related.nothingToOffer")}
    />
  );
}

interface MedicationListRow {
  id: string;
  name: string;
  dose: string;
  active: boolean;
}

function MedicationPicker({
  selected,
  onChange,

  known,
  open,
  onOpenChange,
}: PickerProps) {
  const { t, locale } = useTranslations();
  const list = useQuery({
    queryKey: queryKeys.medications(),
    queryFn: () => apiGet<MedicationListRow[]>("/api/medications"),
  });
  const options: EntityLinkOption[] = (
    Array.isArray(list.data) ? list.data : []
  ).map((med) => ({
    id: med.id,
    label: med.dose
      ? `${med.name} ${formatDose(med.dose, t, locale)}`
      : med.name,
    href: recordHref("medication", med.id),
  }));
  return (
    <EntityLinkPicker
      sheetOnly
      open={open}
      onOpenChange={onOpenChange}
      icon={Pill}
      title={t("links.related.pick.medication")}
      slot="related-link-medication"
      pending={list.isPending}
      error={list.error}
      errorLabel={t("links.picker.loadError")}
      onRetry={() => void list.refetch()}
      selected={selected}
      onChange={onChange}
      options={options}
      knownOptions={known}
      searchPlaceholder={t("links.picker.searchPlaceholder")}
      emptyLabel={t("links.related.nothingToOffer")}
    />
  );
}

function DosePicker({
  selected,
  onChange,
  anchor,
  known,
  open,
  onOpenChange,
}: PickerProps) {
  const { t } = useTranslations();
  const calendarDate = useCalendarDate();
  const doses = useVaccinations(null, true);
  const options = recordOptions(
    (doses.data?.vaccinations ?? []).map((dose) => ({
      id: dose.id,
      label: dose.catalogEntry?.slug
        ? t(`vaccinations.catalog.${dose.catalogEntry.slug}`)
        : (dose.vaccineName ?? t("vaccinations.suggestion.unnamed")),
      occurredAt: dose.occurredAt,
      href: recordHref("vaccination", dose.id),
    })),
    anchor,
    { suggested: t("links.picker.suggested"), date: calendarDate },
  );
  return (
    <EntityLinkPicker
      sheetOnly
      open={open}
      onOpenChange={onOpenChange}
      icon={Syringe}
      title={t("links.related.pick.vaccination")}
      slot="related-link-vaccination"
      pending={doses.isPending}
      error={doses.error}
      errorLabel={t("links.picker.loadError")}
      onRetry={() => void doses.refetch()}
      selected={selected}
      onChange={onChange}
      options={options}
      knownOptions={known}
      searchPlaceholder={t("links.picker.searchPlaceholder")}
      emptyLabel={t("links.related.nothingToOffer")}
    />
  );
}

const PICKERS: Record<LinkableKind, (props: PickerProps) => React.ReactNode> = {
  conditionEpisode: ConditionPicker,
  document: DocumentPicker,
  encounter: VisitPicker,
  medication: MedicationPicker,
  vaccination: DosePicker,
};

/** The picker for `kind`. */
export function RelatedPicker({
  kind,
  ...props
}: PickerProps & { kind: LinkableKind }) {
  const Picker = PICKERS[kind];
  return <Picker {...props} />;
}
