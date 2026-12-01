"use client";

/**
 * "Log past doses": record every open scheduled dose of a range of days as
 * taken, for the days a person took the medication and did not log it.
 *
 * The person picks the days (the last seven by default, at most ninety); the
 * server answers which doses of the plan are still open in them
 * (`GET /api/medications/{id}/intake/backfill`), grouped here by day, and
 * what they take from stock. The confirm records exactly those, each at its
 * scheduled time (`POST`, same range); the client never names a dose.
 */

import { useId, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCheck, Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { ListGroup, ListItem } from "@/components/ui/list-row";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { useTodayKey } from "@/components/day/use-today-key";
import { apiGet, apiPost } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { showErrorToast } from "@/lib/errors/error-toast";
import { formatDateWithWeekdaySmart } from "@/lib/date-format";
import {
  useDateFormatPreference,
  useFormatters,
  useTranslations,
} from "@/lib/i18n/context";
import { invalidateMedicationReads, queryKeys } from "@/lib/query-keys";
import { daysBetweenDateKeys, shiftDateKey } from "@/lib/tz/format";

/** The longest range, in days; the server holds the same bound. */
const MAX_DAYS = 90;
/** The range the sheet opens with: the last seven days, today included. */
const DEFAULT_DAYS = 7;

interface BackfillPreview {
  count: number;
  stockUnits: number | null;
  slots: { slotInstant: string; dayKey: string }[];
}

interface BackfillResult {
  recorded: number;
}

/** The open doses grouped by day, oldest day first. */
export function groupSlotsByDay(
  slots: BackfillPreview["slots"],
): { dayKey: string; instants: string[] }[] {
  const days: { dayKey: string; instants: string[] }[] = [];
  for (const slot of slots) {
    const last = days[days.length - 1];
    if (last && last.dayKey === slot.dayKey)
      last.instants.push(slot.slotInstant);
    else days.push({ dayKey: slot.dayKey, instants: [slot.slotInstant] });
  }
  return days;
}

export interface BackfillDosesSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  medicationId: string;
}

export function BackfillDosesSheet({
  open,
  onOpenChange,
  medicationId,
}: BackfillDosesSheetProps) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const todayKey = useTodayKey();
  const fieldId = useId();
  const [from, setFrom] = useState(() =>
    shiftDateKey(todayKey, -(DEFAULT_DAYS - 1)),
  );
  const [to, setTo] = useState<string>(todayKey);
  const [busy, setBusy] = useState(false);

  const span = from && to ? daysBetweenDateKeys(from, to) + 1 : NaN;
  const rangeValid =
    Number.isFinite(span) && span >= 1 && span <= MAX_DAYS && to <= todayKey;

  const preview = useQuery({
    queryKey: queryKeys.medicationBackfillPreview(medicationId, from, to),
    queryFn: () =>
      apiGet<BackfillPreview>(
        `/api/medications/${medicationId}/intake/backfill?${new URLSearchParams(
          { from, to },
        )}`,
      ),
    enabled: open && rangeValid,
  });
  const count = preview.data?.count ?? 0;

  async function confirm() {
    if (busy || !rangeValid || count === 0) return;
    setBusy(true);
    try {
      const result = await apiPost<BackfillResult>(
        `/api/medications/${medicationId}/intake/backfill`,
        { from, to },
      );
      // The count the server recorded; a range that held nothing new reads
      // as a plain notice, never as a success.
      if (result.recorded > 0) {
        toast.success(
          t("medications.backfillRange.done", { count: result.recorded }),
        );
      } else {
        toast(t("medications.backfillRange.nothing"));
      }
      void invalidateMedicationReads(queryClient);
      onOpenChange(false);
    } catch (err) {
      showErrorToast(
        localizedApiError(err, t, "medications.backfillRange.failed"),
        { cause: err },
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={(next) => !busy && onOpenChange(next)}
      title={t("medications.backfillRange.action")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button
            type="button"
            onClick={() => void confirm()}
            disabled={busy || !rangeValid || count === 0 || preview.isFetching}
            aria-busy={busy || undefined}
            data-slot="backfill-confirm"
          >
            {busy ? (
              <Loader2
                aria-hidden="true"
                className="size-4 animate-spin motion-reduce:animate-none"
              />
            ) : (
              <CheckCheck aria-hidden="true" className="size-4" />
            )}
            {t("medications.backfillRange.confirm", { count })}
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-slot="backfill-sheet">
        <div className="grid grid-cols-2 gap-3">
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${fieldId}-from`}>
              {t("medications.backfillRange.from")}
            </Label>
            <DateField
              id={`${fieldId}-from`}
              value={from}
              max={to || todayKey}
              onChange={setFrom}
              data-testid="backfill-from"
            />
          </div>
          <div className="min-w-0 space-y-1.5">
            <Label htmlFor={`${fieldId}-to`}>
              {t("medications.backfillRange.to")}
            </Label>
            <DateField
              id={`${fieldId}-to`}
              value={to}
              min={from || undefined}
              max={todayKey}
              onChange={setTo}
              data-testid="backfill-to"
            />
          </div>
        </div>

        {!rangeValid ? (
          <p className="text-destructive text-sm" role="alert">
            {t("medications.backfillRange.rangeInvalid", { days: MAX_DAYS })}
          </p>
        ) : preview.isError ? (
          <QueryErrorRow
            inset
            error={preview.error}
            slot="backfill-preview-error"
            message={t("medications.backfillRange.loadFailed")}
            onRetry={() => void preview.refetch()}
          />
        ) : preview.isLoading ? (
          <div
            className="text-muted-foreground flex items-center gap-2 py-4 text-sm"
            role="status"
            aria-busy="true"
          >
            <Loader2
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
          </div>
        ) : count === 0 ? (
          <EmptyState
            variant="plain"
            title={t("medications.backfillRange.empty")}
            data-slot="backfill-empty"
          />
        ) : (
          <BackfillPreviewList
            count={count}
            stockUnits={preview.data?.stockUnits ?? null}
            slots={preview.data?.slots ?? []}
          />
        )}
      </div>
    </ResponsiveSheet>
  );
}

/** The open doses of the range: the count, the stock, one row per day. */
function BackfillPreviewList({
  count,
  stockUnits,
  slots,
}: {
  count: number;
  stockUnits: number | null;
  slots: BackfillPreview["slots"];
}) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const datePref = useDateFormatPreference();
  const days = groupSlotsByDay(slots);
  return (
    <div className="space-y-2" data-slot="backfill-preview">
      <div className="flex items-baseline justify-between gap-3">
        <p
          className="text-foreground text-sm font-medium"
          data-slot="backfill-count"
        >
          {t("medications.backfillRange.openCount", { count })}
        </p>
        {stockUnits != null && (
          <p
            className="text-muted-foreground text-sm"
            data-slot="backfill-stock"
          >
            {t("medications.backfillRange.stock", {
              units: stockUnits,
            })}
          </p>
        )}
      </div>
      <ListGroup data-slot="backfill-days">
        {days.map((day) => (
          <ListItem
            key={day.dayKey}
            title={formatDateWithWeekdaySmart(day.dayKey, datePref, locale)}
            trailing={
              <span className="text-muted-foreground text-sm tabular-nums">
                {day.instants.map((at) => fmt.time(new Date(at))).join(", ")}
              </span>
            }
            chevron={false}
          />
        ))}
      </ListGroup>
    </div>
  );
}
