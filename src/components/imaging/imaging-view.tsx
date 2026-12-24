"use client";

/**
 * Imaging exams (#1672), on the domain page template: the header, then one
 * group of rows per year, newest year and newest exam first. The years are
 * cut from the served order (`performedAt` desc), the way the document vault
 * cuts its months, so the payload stays the flat list the iOS client reads.
 * A row is the exam (modality, body part, side) over one meta line (day and
 * clinic); the trailing value is how many files are filed against it.
 * Tapping a row opens its sheet; an empty page is one group's single add
 * row. No summary zone, no hint text. With exams of more than one modality,
 * the list rail's one pill narrows the rows to a modality.
 */
import { useState } from "react";
import { Paperclip, Plus, ScanLine } from "lucide-react";

import { Button } from "@/components/ui/button";
import { FilterBar, FilterBarSelect } from "@/components/ui/filter-bar";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { PageHeader } from "@/components/ui/page-header";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAuth } from "@/hooks/use-auth";
import { useDeepLinkedRecord } from "@/hooks/use-deep-linked-record";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { formatDate as formatCalendarDate } from "@/lib/date-format";
import { useDateFormatPreference, useTranslations } from "@/lib/i18n/context";

import { imagingRegionLabel } from "@/lib/imaging/labels";
import { IMAGING_MODALITIES, type ImagingModality } from "@/lib/imaging/shared";

import { ImagingSheet } from "./imaging-sheet";
import { useImagingExams, type ImagingExam } from "./use-imaging";

/**
 * The served order cut into calendar years. `performedAt` is a calendar day
 * stored at 12:00 UTC, so its first four characters are the exam's year in
 * every time zone. Order is kept, never re-sorted: the server's order wins.
 */
export function groupExamsByYear(
  exams: readonly ImagingExam[],
): { year: string; exams: ImagingExam[] }[] {
  const groups: { year: string; exams: ImagingExam[] }[] = [];
  for (const exam of exams) {
    const year = exam.performedAt.slice(0, 4);
    const last = groups.at(-1);
    if (last?.year === year) last.exams.push(exam);
    else groups.push({ year, exams: [exam] });
  }
  return groups;
}

/** The modalities the exams use, in the form's order. */
export function presentModalities(
  exams: readonly ImagingExam[],
): ImagingModality[] {
  const used = new Set(exams.map((exam) => exam.modality));
  return IMAGING_MODALITIES.filter((modality) => used.has(modality));
}

export function ImagingView() {
  const { t, locale } = useTranslations();
  const dateFormat = useDateFormatPreference();
  const { user } = useAuth();
  const { canWriteDomain, canManageDomain } = useRecordCapabilities();
  // POST answers at WRITE on the labs section; edit and delete at MANAGE.
  const canAdd = canWriteDomain("labs");
  const canManage = canManageDomain("labs");
  const documentsEnabled = user?.modules?.inboundDocuments !== false;
  const { data, isLoading, isError, error, refetch } = useImagingExams();
  const allExams = data?.exams ?? [];
  const modalities = presentModalities(allExams);
  const [modalityFilter, setModalityFilter] = useState<string>("ALL");
  // A filter on a modality the last exam of which was just deleted or
  // changed falls back to every exam rather than an empty list.
  const activeModality = modalities.includes(modalityFilter as ImagingModality)
    ? modalityFilter
    : "ALL";
  const exams =
    activeModality === "ALL"
      ? allExams
      : allExams.filter((exam) => exam.modality === activeModality);

  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<ImagingExam | null>(null);
  const [session, setSession] = useState(0);
  const openSheet = (exam: ImagingExam | null) => {
    setEditing(exam);
    setSession((n) => n + 1);
    setOpen(true);
  };

  // `?exam=<id>` — a search hit names the exam. Scroll to it and open its
  // sheet; a reader below MANAGE gets the read-only one, as from the row.
  useDeepLinkedRecord({
    param: "exam",
    records: data?.exams,
    anchorAttribute: "data-exam-id",
    open: openSheet,
  });

  const title = (exam: ImagingExam) =>
    [
      t(`imaging.modality.${exam.modality}`),
      imagingRegionLabel(t, exam.bodyPart, exam.side),
    ]
      .filter(Boolean)
      .join(", ");
  const meta = (exam: ImagingExam) =>
    [
      formatCalendarDate(exam.performedAt.slice(0, 10), dateFormat, locale),
      exam.facility,
    ]
      .filter(Boolean)
      .join(", ");

  return (
    <div className="space-y-6" data-slot="imaging-page">
      <PageHeader
        title={t("imaging.title")}
        actions={
          canAdd && allExams.length > 0 ? (
            <Button
              className="min-h-11 sm:min-h-9"
              data-slot="imaging-add"
              onClick={() => openSheet(null)}
            >
              <Plus className="size-4" />
              {t("common.add")}
            </Button>
          ) : null
        }
      />

      {isLoading ? (
        <div className="space-y-2">
          <Skeleton className="h-14 w-full" />
          <Skeleton className="h-14 w-full" />
        </div>
      ) : isError ? (
        <QueryErrorCard
          error={error}
          title={t("imaging.loadError")}
          onRetry={() => void refetch()}
        />
      ) : (
        <div className="space-y-6">
          {modalities.length > 1 ? (
            <FilterBar
              isFiltered={activeModality !== "ALL"}
              onReset={() => setModalityFilter("ALL")}
            >
              <FilterBarSelect
                label={t("imaging.form.modality")}
                value={activeModality}
                onValueChange={setModalityFilter}
                allLabel={t("imaging.form.modalityAll")}
                options={modalities.map((modality) => ({
                  value: modality,
                  label: t(`imaging.modality.${modality}`),
                }))}
              />
            </FilterBar>
          ) : null}
          {exams.length === 0 ? (
            <ListGroup
              empty={
                canAdd
                  ? {
                      label: t("imaging.addFirst"),
                      onSelect: () => openSheet(null),
                    }
                  : undefined
              }
            />
          ) : (
            groupExamsByYear(exams).map((group) => (
              <section
                key={group.year}
                className="space-y-2"
                data-slot="imaging-group"
                data-year={group.year}
              >
                <h2 className="flex items-baseline gap-2 text-sm font-semibold tabular-nums">
                  {group.year}
                  <span className="text-muted-foreground font-normal">
                    {group.exams.length}
                  </span>
                </h2>
                <ListGroup>
                  {group.exams.map((exam) => (
                    <ListItem
                      key={exam.id}
                      data-slot="imaging-row"
                      data-exam-id={exam.id}
                      icon={
                        <span className="bg-muted text-muted-foreground flex size-8 items-center justify-center rounded-lg">
                          <ScanLine className="size-4" aria-hidden />
                        </span>
                      }
                      title={title(exam)}
                      meta={meta(exam)}
                      trailing={
                        exam.documents.length > 0 ? (
                          <span
                            data-slot="imaging-file-count"
                            className="inline-flex items-center gap-1"
                            aria-label={t("imaging.fileCount", {
                              count: exam.documents.length,
                            })}
                          >
                            <Paperclip
                              className="text-muted-foreground size-3.5"
                              aria-hidden
                            />
                            {exam.documents.length}
                          </span>
                        ) : undefined
                      }
                      // One rule for every group: no row carries a chevron,
                      // whether it shows a file count or not.
                      chevron={false}
                      onSelect={() => openSheet(exam)}
                    />
                  ))}
                </ListGroup>
              </section>
            ))
          )}
        </div>
      )}

      <ImagingSheet
        key={session}
        open={open}
        onOpenChange={setOpen}
        exam={editing}
        documentsEnabled={documentsEnabled}
        readOnly={editing !== null && !canManage}
      />
    </div>
  );
}
