"use client";

import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { useId, useMemo, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Pencil } from "lucide-react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import {
  DeleteButton,
  EditSheetFooter,
  SortableHead,
} from "@/components/data-list";
import { Button } from "@/components/ui/button";
import { DateTimeField } from "@/components/ui/date-time-field";
import { Label } from "@/components/ui/label";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import {
  SeededFormDiscardDialog,
  useSeededFormDismissal,
} from "@/components/forms/use-seeded-form-dismissal";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { useTableSort } from "@/hooks/use-table-sort";
import { apiDelete, apiPut } from "@/lib/api/api-fetch";
import { restoreDeleted } from "@/lib/api/restore-deleted";
import { localizedApiError } from "@/lib/api/localized-error";
import { formatLabReading } from "@/lib/labs/format-value";
import { LabConvertedNote } from "./lab-converted-note";
import { resolveNoteForUpdate } from "@/lib/labs/note-update";
import {
  editedReading,
  resolveValueForUpdate,
  valueEditSeed,
} from "@/lib/labs/value-update";
import { useFormTimezone } from "@/hooks/use-form-timezone";
import { useTranslations } from "@/lib/i18n/context";
import { parseDecimalEntry } from "@/lib/measurements/entry-units";
import { invalidateKeys, labDependentKeys, queryKeys } from "@/lib/query-keys";

import { ReferenceRangeBadge } from "./reference-range-badge";
import { LabSourceLine, labSourceLabel } from "./lab-source-line";
import { LabReferenceRangeBar } from "./lab-reference-range-bar";
import { SourceRangeNote } from "./source-range-note";
import {
  fetchLabResultDetail,
  LabResultRelatedLinks,
} from "./lab-result-related-links";
import { LabReadingValue } from "./lab-reading-value";
import { LabValueEditField } from "./lab-value-edit-field";
import type { LabResultDto } from "./types";
import { LabDayLink, useLabDate, useLabNumber } from "./use-lab-format";
import { labUnitDisplay } from "@/lib/labs/dimensionless";
import { undoAction } from "@/lib/undo-toast";
import { instantFieldValue, instantFromField } from "@/lib/tz/instant-field";

const NOTE_MAX_LENGTH = 2000;

// The sample-date column opens descending (newest first); every other column
// opens ascending.
const LAB_DESC_COLUMNS = new Set(["takenAt"]);

// Stable ordering for the reference-range column so a sort produces a
// predictable below → in-range → above → unknown progression.
const RANGE_RANK: Record<string, number> = {
  below: 0,
  "in-range": 1,
  above: 2,
  unknown: 3,
};

/** The number and its unit apart, as the day sets every value. */
function valueAndUnit(
  reading: LabResultDto,
  labNumber: ReturnType<typeof useLabNumber>,
  t: (key: string) => string,
) {
  const isText = reading.value === null;
  return {
    value: isText
      ? (reading.valueText ?? "")
      : labNumber(reading.value as number, reading.sourceValue),
    unit: reading.unitMissing
      ? t("labs.unit.missing")
      : isText
        ? undefined
        : labUnitDisplay(reading.unit),
  };
}

/**
 * v1.18.1 — reverse-chronological reading history for one biomarker, with
 * full edit + delete. Edit opens a sheet that loads the decrypted note
 * from the single-resource GET; delete soft-deletes with an Undo toast that
 * restores via `/api/labs/restore` (the measurement pattern). An edit
 * overwrites in place — there is no append-only amendment trail.
 */
export function LabHistoryList({
  readings,
  markerUnit,
}: {
  readings: LabResultDto[];
  /** The unit of the marker the readings belong to. */
  markerUnit?: string;
}) {
  const { t, locale } = useTranslations();
  const labNumber = useLabNumber();
  const labDate = useLabDate();
  const { canManageDomain } = useRecordCapabilities();
  // What the day shows at its top when opened from a reading: the value and
  // the reading before it, the comparison a draw is read against.
  const chronological = [...readings].sort(
    (a, b) => new Date(a.takenAt).getTime() - new Date(b.takenAt).getTime(),
  );
  const labDayFocus = (reading: LabResultDto) => {
    const at = chronological.findIndex((r) => r.id === reading.id);
    const before = at > 0 ? chronological[at - 1] : undefined;
    return {
      label: reading.analyte,
      ...valueAndUnit(reading, labNumber, t),
      compare: before
        ? {
            label: t("day.previousReading", { date: labDate(before.takenAt) }),
            value: formatLabReading(before, labNumber, t),
          }
        : undefined,
    };
  };
  const canManageLabs = canManageDomain("labs");
  const queryClient = useQueryClient();

  // Client-side column sort over the in-memory reading feed.
  const { sortBy, sortDir, toggleSort } = useTableSort({
    defaultColumn: "takenAt",
    defaultDir: "desc",
    descColumns: LAB_DESC_COLUMNS,
  });

  const [editingId, setEditingId] = useState<string | null>(null);
  const timeZone = useFormTimezone(editingId);
  const editFormId = useId();
  const [editValue, setEditValue] = useState("");
  const [editUnit, setEditUnit] = useState("");
  const [editValueText, setEditValueText] = useState("");
  const [editTakenAt, setEditTakenAt] = useState("");
  const [editNote, setEditNote] = useState("");
  const [editSeed, setEditSeed] = useState({
    value: "",
    statedUnit: "",
    valueText: "",
    takenAt: "",
    note: "",
  });
  const [editLoading, setEditLoading] = useState(false);
  const [editError, setEditError] = useState<string | null>(null);
  const editing = readings.find((reading) => reading.id === editingId);
  // A qualitative reading has a text field and a PUT with `valueText`.
  const isText = editing?.value === null;
  const editingTakenAt = editing?.takenAt ?? null;
  // Stored without its unit: the form asks for it (`LabValueEditField`).
  const unitMissing = editing?.unitMissing === true;
  // True when the decrypted-note GET failed to load for the row being edited.
  // We must NOT send `note: null` in that case — an empty editor then would
  // wipe a note we simply couldn't read. Instead the PUT omits `note` so the
  // server preserves the stored ciphertext untouched.
  const [noteLoadFailed, setNoteLoadFailed] = useState(false);
  const [hasNote, setHasNote] = useState(false);

  function invalidate() {
    void invalidateKeys(queryClient, labDependentKeys);
  }

  async function restore(id: string) {
    try {
      await restoreDeleted("/api/labs/restore", [id]);
      invalidate();
      toast.success(t("labs.restoredToast"));
    } catch (failure) {
      showErrorToast(t("labs.restoreError"), { cause: failure });
    }
  }

  const deleteMutation = useMutation({
    mutationFn: (id: string) => apiDelete(`/api/labs/${id}`),
    onSuccess: (_data, id) => {
      invalidate();
      toast.success(t("labs.deletedToast"), {
        ...undoAction(t, () => void restore(id)),
      });
    },
    onError: (failure) =>
      showErrorToast(t("common.deleteFailed"), { cause: failure }),
  });

  const updateMutation = useMutation({
    mutationFn: (body: {
      id: string;
      // At most one of value / valueText is set, matching the row's type;
      // null leaves the field out of the PUT (an untouched value).
      value: number | null;
      valueText: string | null;
      takenAt: string;
      // `undefined` → omit `note` from the PUT (leave the stored note
      // untouched); `null` → clear it; a string → set it.
      note: string | null | undefined;
    }) =>
      apiPut<LabResultDto>(`/api/labs/${body.id}`, {
        ...editedReading(body, unitMissing, editUnit),
        takenAt: body.takenAt,
        ...(body.note === undefined ? {} : { note: body.note }),
      }),
    onSuccess: () => {
      invalidate();
      toast.success(t("common.saved"));
      setEditSeed({
        value: editValue,
        statedUnit: editUnit,
        valueText: editValueText,
        takenAt: editTakenAt,
        note: editNote,
      });
      dismissEdit();
    },
    onError: (err) => {
      setEditError(localizedApiError(err, t, "labs.editError"));
    },
  });
  const editDismissal = useSeededFormDismissal({
    seed: editSeed,
    value: {
      value: editValue,
      statedUnit: editUnit,
      valueText: editValueText,
      takenAt: editTakenAt,
      note: editNote,
    },
    blocked: updateMutation.isPending,
  });

  async function openEdit(reading: LabResultDto) {
    const seed = {
      value: valueEditSeed(reading, locale),
      statedUnit: reading.unit,
      valueText: reading.valueText ?? "",
      takenAt: instantFieldValue(reading.takenAt, timeZone),
      note: "",
    };
    setEditingId(reading.id);
    setEditUnit(reading.unit);
    setEditValue(seed.value);
    setEditValueText(seed.valueText);
    setEditTakenAt(seed.takenAt);
    setEditNote(seed.note);
    setEditSeed(seed);
    setEditError(null);
    setNoteLoadFailed(false);
    setHasNote(reading.hasNote);
    // Load the decrypted note (list rows withhold it).
    setEditLoading(true);
    try {
      // Through the cache: the related section below reads the same detail.
      const detail = await queryClient.fetchQuery({
        queryKey: queryKeys.labResult(reading.id),
        queryFn: () => fetchLabResultDetail(reading.id),
      });
      setEditNote(detail.note ?? "");
      setEditSeed({ ...seed, note: detail.note ?? "" });
    } catch {
      // Flag it so the submit omits `note` and keeps the stored text, rather
      // than wiping a note that just failed to load.
      setNoteLoadFailed(true);
    } finally {
      setEditLoading(false);
    }
  }

  function dismissEdit() {
    setEditingId(null);
    setEditError(null);
  }

  function closeEdit() {
    editDismissal.requestClose(dismissEdit);
  }

  function submitEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    let numericValue: number | null = null;
    let qualitativeValue: string | null = null;
    if (isText) {
      const trimmed = editValueText.trim();
      if (trimmed === "") {
        setEditError(t("labs.form.requiredError"));
        return;
      }
      qualitativeValue = trimmed;
    } else {
      const parsed = parseDecimalEntry(editValue, locale);
      if (parsed === null) {
        setEditError(t("labs.form.requiredError"));
        return;
      }
      // An untouched field is left out of the PUT (null here), so the stored
      // full-precision value and a conversion record survive a date or note
      // edit.
      numericValue =
        resolveValueForUpdate({
          seed: editSeed.value,
          editorValue: editValue,
          parsed,
        }) ?? null;
    }
    const takenAt = instantFromField(editTakenAt, timeZone, editingTakenAt);
    if (takenAt === null) {
      setEditError(t("labs.editTimestampError"));
      return;
    }
    updateMutation.mutate({
      id: editingId,
      value: numericValue,
      valueText: qualitativeValue,
      takenAt,
      // `undefined` → omit `note` (server preserves the stored note when its
      // decrypted load failed); `null` → clear; text → set.
      note: resolveNoteForUpdate({
        noteLoadFailed,
        hadNote: hasNote,
        editorValue: editNote,
      }),
    });
  }

  const ordered = useMemo(() => {
    const dir = sortDir === "asc" ? 1 : -1;
    return [...readings].sort((a, b) => {
      let cmp = 0;
      switch (sortBy) {
        case "value": {
          // Numeric rows compare by value; qualitative rows (value null) sort
          // after the numeric ones and tie-break on their text.
          if (a.value !== null && b.value !== null) {
            cmp = a.value - b.value;
          } else if (a.value === null && b.value === null) {
            cmp = (a.valueText ?? "").localeCompare(b.valueText ?? "");
          } else {
            cmp = a.value === null ? 1 : -1;
          }
          break;
        }
        case "range":
          cmp =
            (RANGE_RANK[a.rangeStatus] ?? 99) -
            (RANGE_RANK[b.rangeStatus] ?? 99);
          break;
        case "note":
          cmp = Number(a.hasNote) - Number(b.hasNote);
          break;
        case "takenAt":
        default:
          cmp = new Date(a.takenAt).getTime() - new Date(b.takenAt).getTime();
          break;
      }
      // Stable secondary ordering by sample date keeps ties deterministic.
      if (cmp === 0) {
        cmp = new Date(a.takenAt).getTime() - new Date(b.takenAt).getTime();
      }
      return cmp * dir;
    });
  }, [readings, sortBy, sortDir]);

  // One action pair per reading, shared by the phone list and the table.
  const renderActions = (r: LabResultDto) => (
    <div className="flex items-center justify-end gap-1">
      {canManageLabs && (
        <Button
          size="icon"
          variant="ghost"
          // v1.18.10 — 44px touch target on mobile (WCAG
          // 2.5.5), compact 36px on desktop.
          className="size-11 sm:size-9"
          onClick={() => void openEdit(r)}
          aria-label={t("labs.editReading")}
        >
          <Pencil className="h-4 w-4" />
        </Button>
      )}
      <DeleteButton
        domain="labs"
        onConfirm={() => deleteMutation.mutate(r.id)}
        title={t("labs.deleteConfirmTitle")}
        description={deleteDescription(r, t)}
        confirmLabel={t("labs.deleteReading")}
        className="size-11 sm:size-9"
        iconClassName="h-4 w-4"
      />
    </div>
  );

  return (
    <>
      {/* Phones get one stacked row per reading. The table needs ~510 px for
          its five columns, so on a phone it panned sideways inside its
          container and parked the edit / delete buttons off-screen, while the
          range bar's end labels were clipped by the same container. */}
      <ul
        data-slot="lab-history-mobile-list"
        className="divide-border divide-y lg:hidden"
      >
        {ordered.map((r) => (
          <li key={r.id} className="flex items-start gap-3 py-3">
            <div className="min-w-0 flex-1 space-y-2">
              <div className="font-semibold tabular-nums">
                <LabReadingValue reading={r} formatNumber={labNumber} t={t} />
                <LabConvertedNote
                  reading={r}
                  className="text-muted-foreground ml-2 text-xs font-normal"
                />
              </div>
              <LabReferenceRangeBar
                value={r.value}
                referenceLow={r.referenceLow}
                referenceHigh={r.referenceHigh}
                unit={r.unit}
              />
              <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
                <LabDayLink
                  takenAt={r.takenAt}
                  focus={labDayFocus(r)}
                  className="whitespace-nowrap"
                >
                  {labDate(r.takenAt)}
                </LabDayLink>
                <ReferenceRangeBadge status={r.rangeStatus} />
                {r.hasNote ? (
                  <span className="text-xs">{t("labs.hasNote")}</span>
                ) : null}
              </div>
              <SourceRangeNote
                reading={r}
                className="text-muted-foreground block text-xs"
              />
              <LabSourceLine source={r.source} />
            </div>
            {renderActions(r)}
          </li>
        ))}
      </ul>
      <div data-slot="lab-history-table" className="max-lg:hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <SortableHead
                column="value"
                label={t("labs.form.value")}
                currentSort={sortBy}
                currentDir={sortDir}
                onSort={toggleSort}
              />
              <SortableHead
                column="takenAt"
                label={t("labs.form.takenAt")}
                currentSort={sortBy}
                currentDir={sortDir}
                onSort={toggleSort}
              />
              <SortableHead
                column="range"
                label={t("labs.referenceLabel")}
                currentSort={sortBy}
                currentDir={sortDir}
                onSort={toggleSort}
              />
              <SortableHead
                column="note"
                label={t("labs.hasNote")}
                currentSort={sortBy}
                currentDir={sortDir}
                onSort={toggleSort}
              />
              <TableHead>{t("dataList.sourceLabel")}</TableHead>
              <TableHead className="w-20 pr-4 text-right">
                <span className="sr-only">{t("labs.editReading")}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {ordered.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="font-semibold tabular-nums">
                  <div className="space-y-2">
                    <span>
                      <LabReadingValue
                        reading={r}
                        formatNumber={labNumber}
                        t={t}
                      />
                    </span>
                    <LabConvertedNote
                      reading={r}
                      className="text-muted-foreground block text-xs font-normal"
                    />
                    <LabReferenceRangeBar
                      value={r.value}
                      referenceLow={r.referenceLow}
                      referenceHigh={r.referenceHigh}
                      unit={r.unit}
                    />
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                  {/* v1.42 — the draw date opens the day; the row keeps its
                      edit and delete. A draw day is often a visit day. */}
                  <LabDayLink takenAt={r.takenAt} focus={labDayFocus(r)}>
                    {labDate(r.takenAt)}
                  </LabDayLink>
                </TableCell>
                <TableCell>
                  <div className="flex flex-col items-start gap-1">
                    <ReferenceRangeBadge status={r.rangeStatus} />
                    <SourceRangeNote
                      reading={r}
                      className="text-muted-foreground text-xs"
                    />
                  </div>
                </TableCell>
                <TableCell className="text-muted-foreground text-sm">
                  {r.hasNote ? t("labs.hasNote") : ""}
                </TableCell>
                <TableCell className="text-muted-foreground text-sm whitespace-nowrap">
                  {labSourceLabel(r.source, t)}
                </TableCell>
                <TableCell className="pr-4 text-right">
                  {renderActions(r)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>

      <ResponsiveSheet
        open={editingId !== null}
        onOpenChange={(open) => {
          if (!open) closeEdit();
        }}
        title={t("labs.editTitle")}
        description={t("labs.editDescription")}
        footer={
          <EditSheetFooter
            formId={editFormId}
            pending={updateMutation.isPending}
            onCancel={closeEdit}
          />
        }
      >
        <form id={editFormId} onSubmit={submitEdit} className="space-y-4">
          <div className="grid grid-cols-1 gap-4">
            <LabValueEditField
              text={isText}
              value={isText ? editValueText : editValue}
              onChange={isText ? setEditValueText : setEditValue}
              unit={unitMissing ? editUnit : null}
              onUnitChange={setEditUnit}
              markerUnit={markerUnit}
            />
            <div className="space-y-1.5">
              <Label htmlFor="lab-edit-takenAt">{t("labs.form.takenAt")}</Label>
              <DateTimeField
                timeZone={timeZone}
                id="lab-edit-takenAt"
                range="past"
                value={editTakenAt}
                onChange={setEditTakenAt}
                required
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="lab-edit-note">{t("labs.form.note")}</Label>
            <Textarea
              id="lab-edit-note"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              maxLength={NOTE_MAX_LENGTH}
              rows={2}
              disabled={editLoading || (noteLoadFailed && hasNote)}
            />
            {noteLoadFailed && hasNote ? (
              <p className="text-muted-foreground text-xs">
                {t("labs.noteLoadFailed")}
              </p>
            ) : null}
          </div>
          {editError ? (
            <p className="text-destructive text-sm" role="alert">
              {editError}
            </p>
          ) : null}
        </form>
        {editingId ? (
          <LabResultRelatedLinks
            labResultId={editingId}
            takenAt={editingTakenAt}
          />
        ) : null}
      </ResponsiveSheet>
      <SeededFormDiscardDialog
        open={editDismissal.discardDialogOpen}
        onConfirm={editDismissal.confirmDiscard}
        onCancel={editDismissal.cancelDiscard}
      />
    </>
  );
}

/**
 * The delete question. A reading from Apple Health's Health Records stays
 * deleted (the next import recognises it and leaves it out), so its question
 * says so: nothing on the row will bring it back.
 */
function deleteDescription(
  reading: LabResultDto,
  t: (key: string) => string,
): string {
  const base = t("labs.deleteConfirmDescription");
  return reading.source === "APPLE_HEALTH"
    ? `${base} ${t("labs.deleteAppleHealthNote")}`
    : base;
}
