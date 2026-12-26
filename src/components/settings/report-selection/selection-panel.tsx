"use client";

/**
 * Settings → Export → the health-record export panel.
 *
 * One surface driving `POST /api/export/health-record`: a format radio, the
 * reporting window, the practice line, the scope picker, and the generate
 * action that streams the artefact as a download.
 *
 * Three states, by design:
 *
 *   1. First run (no saved selection): NOTHING is selected. The picker opens
 *      expanded so the standard-report button and the empty fenced tier are
 *      both in view, and Generate is disabled until something is ticked. One
 *      click on that button still produces a complete doctor's report, so the
 *      fast path costs one interaction, not a scope nobody chose.
 *   2. Repeat run: the picker is collapsed behind its disclosure, the saved
 *      selection is loaded, and the scope line under the button says what will
 *      be in the document. Two interactions after navigation, and the reading
 *      is the consent check.
 *   3. Editing: a group row is one control for up to sixteen leaves; the leaf
 *      grid opens only when the scope actually changes, which is rare.
 *
 * The saved selection seeds per-user during render with a stored-id guard —
 * `useAuth` resolves asynchronously, so a `useState` initialiser would read
 * `undefined` and stick — and the per-user gate means a late re-resolve never
 * clobbers edits the user is in the middle of.
 */
import { isCalendarDateKey } from "@/lib/tz/date-only";
import Link from "next/link";
import { useId, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  ChevronDown,
  Download,
  FileText,
  FolderOpen,
  Loader2,
} from "lucide-react";

import { SettingsCardActions } from "@/components/settings/_card-actions";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { Button } from "@/components/ui/button";
import { DateField } from "@/components/ui/date-field";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { NativeSelect } from "@/components/ui/native-select";
import { ReportVisitOffer } from "./report-visit-offer";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { useRovingRadioGroup } from "@/hooks/use-roving-radio-group";
import { apiFetchRaw } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import {
  recentProofErrorMessage,
  throwIfReproofRequired,
  useRecentProof,
} from "@/components/settings/security-section/use-recent-proof";
import { isFullAccount, useAuth } from "@/hooks/use-auth";
import { useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import type { ReportLeafId } from "@/lib/report-selection/catalogue";
import {
  parseSavedProfile,
  SAVED_PROFILE_FALLBACK,
} from "@/lib/report-selection/profile-shape";
import { orderLeaves } from "@/lib/report-selection/catalogue";

import { ReportScopePicker } from "./report-scope-picker";
import { ReportVisitSelect, useReportVisit } from "./report-visit-select";
import { ScopeSummary } from "./scope-summary";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import {
  DEFAULT_TIMEZONE,
  detectBrowserTimezone,
  shiftDateKey,
  validTimezoneOr,
} from "@/lib/tz/format";
import { InlineAction } from "@/components/ui/inline-action";

type ExportFormat = "pdf" | "fhir" | "package";

const EXPORT_FORMATS: readonly ExportFormat[] = ["pdf", "fhir", "package"];
const PRESET_RANGES = [30, 90, 180, 365] as const;

/**
 * The custom window a link into the panel asks for, when both ends are
 * calendar dates in order, and the visit whose open questions the report
 * should carry. Anything else opens the panel as usual.
 */
export function readLinkedReportRange(): {
  from: string;
  to: string;
  visit: string | null;
} | null {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const from = params.get("reportFrom");
  const to = params.get("reportTo");
  if (!from || !to || !isCalendarDateKey(from) || !isCalendarDateKey(to)) {
    return null;
  }
  return from <= to ? { from, to, visit: params.get("reportVisit") } : null;
}

/** A refusal already worded for the panel; shown as it is. */
class ReportRequestError extends Error {}

export function HealthRecordExportPanel() {
  const { t, locale } = useTranslations();
  const { user } = useAuth();
  // The report reads its window in the profile zone (the server's
  // `reportTz`), so the picked days are cut there too.
  const reportTz = validTimezoneOr(
    user?.timezone ?? detectBrowserTimezone(),
    DEFAULT_TIMEZONE,
  );
  const queryClient = useQueryClient();

  const [format, setFormat] = useState<ExportFormat>(
    SAVED_PROFILE_FALLBACK.format,
  );
  const [days, setDays] = useState<number>(SAVED_PROFILE_FALLBACK.rangeDays);
  // v1.42 — `?reportFrom=&reportTo=` (the visit preparation's "Doctor
  // report for this period") opens the panel on that custom window, and
  // `&reportVisit=` ticks that visit's questions like the offer below. Read
  // once, on the first client render; the person can change it from there.
  const [linkedRange] = useState(readLinkedReportRange);
  const linkedLeaves: ReportLeafId[] = linkedRange?.visit
    ? ["VISIT_QUESTIONS"]
    : [];
  const [customRange, setCustomRange] = useState(linkedRange !== null);
  const [startDate, setStartDate] = useState(linkedRange?.from ?? "");
  const [endDate, setEndDate] = useState(linkedRange?.to ?? "");
  const [practiceName, setPracticeName] = useState("");
  const [includeCharts, setIncludeCharts] = useState<boolean>(
    SAVED_PROFILE_FALLBACK.includeCharts,
  );
  // Empty until a human ticks something or comes from a visit's own report
  // button, which asks for that visit's questions. There is no default selection to get
  // wrong, because there is no default selection.
  const [selected, setSelected] = useState<ReadonlySet<ReportLeafId>>(
    () => new Set(linkedLeaves),
  );
  const reportVisit = useReportVisit(selected, { initial: linkedRange?.visit });
  const [seededUserId, setSeededUserId] = useState<string | null>(null);
  // A first run opens the picker: with nothing selected, the standard-report
  // button and the empty groups are the two things the person needs to see.
  const [pickerOpen, setPickerOpen] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const pickerPanelId = useId();
  const scopeSummaryId = useId();

  if (isFullAccount(user) && user.id !== seededUserId) {
    setSeededUserId(user.id);
    setPracticeName(user.lastReportPracticeName ?? "");
    const saved = parseSavedProfile(user.reportSelection);
    if (saved) {
      setSelected(
        new Set([...(saved.leaves as ReportLeafId[]), ...linkedLeaves]),
      );
      setFormat(saved.format);
      setDays(saved.rangeDays);
      setIncludeCharts(saved.includeCharts);
      setPickerOpen(linkedLeaves.length > 0);
    }
  }

  const isPdfLike = format === "pdf" || format === "package";

  const { getRadioProps: getFormatRadioProps } = useRovingRadioGroup({
    count: EXPORT_FORMATS.length,
    selectedIndex: EXPORT_FORMATS.indexOf(format),
    onSelect: (index) => setFormat(EXPORT_FORMATS[index]!),
  });

  // The report is built from the whole record, so it asks for a fresh proof
  // unless the session signed in or re-proved within five minutes.
  const recentProof = useRecentProof();

  async function handleGenerate() {
    setBusy(true);
    setError(null);
    try {
      await recentProof.run(generateOnce);
    } catch (err) {
      if (err instanceof ReportRequestError) {
        setError(err.message);
        return;
      }
      const message = recentProofErrorMessage(
        err,
        localizedApiError(err, t, "settings.healthRecord.errorGeneric"),
      );
      if (message) setError(message);
    } finally {
      setBusy(false);
    }
  }

  async function generateOnce() {
    const range =
      customRange && startDate && endDate
        ? {
            // The picked days are the user's days: from the first instant
            // of the first to the last instant of the last, in their zone.
            // UTC midnight started the window the previous evening west of
            // UTC, and the report read it as one day more.
            startDate: startOfLocalDayKey(startDate, reportTz).toISOString(),
            endDate: new Date(
              startOfLocalDayKey(shiftDateKey(endDate, 1), reportTz).getTime() -
                1,
            ).toISOString(),
          }
        : { days };
    const res = await throwIfReproofRequired(
      await apiFetchRaw("/api/export/health-record", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          format,
          // Carry the active in-app locale so the artefact matches the UI
          // language instead of falling back to Accept-Language on the server.
          locale,
          range,
          practiceName: practiceName.trim() || undefined,
          includeCharts,
          selection: { v: 2, leaves: orderLeaves(selected) },
          encounterId: reportVisit.encounterId,
        }),
      }),
    );
    if (!res.ok) {
      throw new ReportRequestError(
        res.status === 429
          ? t("settings.healthRecord.errorRateLimit")
          : res.status === 403
            ? t("settings.healthRecord.errorModuleDisabled")
            : t("settings.healthRecord.errorGeneric"),
      );
    }
    const blob = await res.blob();
    const ext = format === "pdf" ? "pdf" : format === "fhir" ? "json" : "zip";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: file name stamp, not a day shown or compared
    a.download = `healthlog-health-record-${new Date()
      .toISOString()
      .slice(0, 10)}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    // The route just persisted the practice name and the selection, so the
    // cached `/me` payload is stale. Refresh it, or a remount would seed from
    // the previous values.
    void queryClient.invalidateQueries({ queryKey: queryKeys.authMe() });
  }

  return (
    <SettingsCard
      as="section"
      aria-labelledby="health-record-export-title"
      data-testid="health-record-export-panel"
    >
      <SettingsCardHeader
        anchor="health-record"
        tourId="export-hero"
        icon={FileText}
        titleId="health-record-export-title"
        title={t("settings.healthRecord.title")}
      />

      <div className="space-y-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <fieldset className="space-y-1.5">
            <legend className="text-sm leading-none font-medium">
              {t("settings.healthRecord.format")}
            </legend>
            <div className="flex flex-wrap gap-2" role="radiogroup">
              {EXPORT_FORMATS.map((f, index) => (
                <Button
                  key={f}
                  type="button"
                  role="radio"
                  aria-checked={format === f}
                  variant={format === f ? "default" : "outline"}
                  size="sm"
                  onClick={() => setFormat(f)}
                  {...getFormatRadioProps(index)}
                >
                  {t(`settings.healthRecord.format_${f}`)}
                </Button>
              ))}
            </div>
          </fieldset>

          <div className="space-y-1.5">
            <Label htmlFor="hr-range">{t("settings.healthRecord.range")}</Label>
            <NativeSelect
              id="hr-range"
              value={customRange ? "custom" : String(days)}
              onChange={(e) => {
                if (e.target.value === "custom") {
                  setCustomRange(true);
                  return;
                }
                setCustomRange(false);
                setDays(Number(e.target.value));
              }}
            >
              {PRESET_RANGES.map((preset) => (
                <option key={preset} value={String(preset)}>
                  {t(`settings.healthRecord.range${preset}`)}
                </option>
              ))}
              <option value="custom">
                {t("settings.healthRecord.rangeCustom")}
              </option>
            </NativeSelect>
            {/* Entry point into the document vault for the report period
                (navigation only). Only rendered when the module is enabled. */}
            {user?.modules?.inboundDocuments ? (
              <InlineAction asChild tone="muted" className="gap-1.5">
                <Link href={`/documents?year=${new Date().getFullYear()}`}>
                  <FolderOpen className="size-3.5" aria-hidden />
                  {t("settings.healthRecord.documentsLink")}
                </Link>
              </InlineAction>
            ) : null}
          </div>
        </div>

        {/* Never auto-applies: a press sets what stays editable below. */}
        <ReportVisitOffer
          onUseVisitWindow={({ from, to, questionsOf }) => {
            setCustomRange(true);
            if (from) setStartDate(from);
            setEndDate(to);
            if (!questionsOf) return;
            reportVisit.choose(questionsOf);
            setSelected((prev) => new Set(prev).add("VISIT_QUESTIONS"));
            setPickerOpen(true);
          }}
        />

        {customRange ? (
          <CustomRangeFields
            start={startDate}
            end={endDate}
            onStart={setStartDate}
            onEnd={setEndDate}
          />
        ) : null}

        {isPdfLike && (
          <div className="space-y-1.5">
            <Label htmlFor="hr-practice" optional>
              {t("settings.healthRecord.practiceName")}
            </Label>
            <Input
              id="hr-practice"
              value={practiceName}
              onChange={(e) => setPracticeName(e.target.value)}
              maxLength={120}
              placeholder={t("settings.healthRecord.practiceNamePlaceholder")}
            />
          </div>
        )}

        <fieldset className="space-y-3">
          <legend className="sr-only">
            {t("settings.healthRecord.includedData")}
          </legend>
          <IncludedDataToggle
            open={pickerOpen}
            controls={pickerPanelId}
            onToggle={() => setPickerOpen((v) => !v)}
            label={t("settings.healthRecord.includedData")}
          />

          {pickerOpen && (
            <div
              id={pickerPanelId}
              data-testid="health-record-included-data-panel"
              className="animate-insight-in space-y-3"
              style={{ animationDuration: "200ms" }}
            >
              <ReportScopePicker
                surface="export"
                selected={selected}
                onChange={setSelected}
              />
              {isPdfLike ? (
                <SettingRows>
                  <SwitchRow
                    label={t("settings.healthRecord.includeCharts")}
                    checked={includeCharts}
                    onCheckedChange={() => setIncludeCharts((v) => !v)}
                  />
                </SettingRows>
              ) : null}
            </div>
          )}
        </fieldset>

        <ReportVisitSelect {...reportVisit} />

        <ScopeSummary
          t={t}
          id={scopeSummaryId}
          surface="export"
          selected={selected}
        />

        {error && (
          <p role="alert" className="text-destructive text-sm">
            {error}
          </p>
        )}

        {/* An empty scope makes no document. The scope line above says why
            and describes the button, so a screen reader hears it too. */}
        <SettingsCardActions>
          <Button
            type="button"
            size="sm"
            onClick={handleGenerate}
            disabled={busy || selected.size === 0}
            aria-describedby={scopeSummaryId}
            data-testid="health-record-generate"
          >
            {busy ? (
              <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
            ) : (
              <Download className="h-4 w-4" />
            )}
            {t("settings.healthRecord.generate")}
          </Button>
        </SettingsCardActions>
      </div>
      {recentProof.dialog}
    </SettingsCard>
  );
}

/** The two days of a custom window, each bounded by the other. */
function CustomRangeFields({
  start,
  end,
  onStart,
  onEnd,
}: {
  start: string;
  end: string;
  onStart: (day: string) => void;
  onEnd: (day: string) => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <Label htmlFor="hr-range-start">
          {t("settings.healthRecord.rangeCustomStart")}
        </Label>
        <DateField
          id="hr-range-start"
          value={start}
          onChange={onStart}
          max={end || undefined}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="hr-range-end">
          {t("settings.healthRecord.rangeCustomEnd")}
        </Label>
        <DateField
          id="hr-range-end"
          value={end}
          onChange={onEnd}
          min={start || undefined}
        />
      </div>
    </div>
  );
}

/**
 * The disclosure of the included-data picker as one row of the card: the
 * whole line opens the picker, the chevron stands where a row's value ends.
 */
function IncludedDataToggle({
  open,
  controls,
  onToggle,
  label,
}: {
  open: boolean;
  controls: string;
  onToggle: () => void;
  label: string;
}) {
  return (
    <SettingRows>
      <SettingRow
        className="hover:bg-muted/40 has-[button:focus-visible]:ring-ring/50 relative transition-colors has-[button:focus-visible]:ring-[3px] has-[button:focus-visible]:ring-inset"
        label={
          <button
            type="button"
            data-testid="health-record-included-data-toggle"
            aria-expanded={open}
            aria-controls={controls}
            onClick={onToggle}
            className="text-left after:absolute after:inset-0 after:content-[''] focus-visible:outline-none"
          >
            {label}
          </button>
        }
        trailing={
          <span
            aria-hidden="true"
            className="text-muted-foreground flex size-8 shrink-0 items-center justify-center"
          >
            <ChevronDown
              className={cn(
                "size-4 transition-transform",
                open && "rotate-180",
              )}
            />
          </span>
        }
      />
    </SettingRows>
  );
}
