"use client";

import { useEffect, useId, useState } from "react";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { SwitchRow } from "@/components/ui/switch-row";
import { Textarea } from "@/components/ui/textarea";
import { ApiError, apiPatch } from "@/lib/api/api-fetch";
import { changedFields } from "@/lib/api/changed-fields";
import { useIdempotentPost } from "@/lib/api/use-idempotent-post";
import { localizedApiError } from "@/lib/api/localized-error";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import {
  formatDecimalEntry,
  parseDecimalEntry,
  readRangeEntry,
} from "@/lib/measurements/entry-units";
import { queryKeys } from "@/lib/query-keys";

import type { CustomMetricDto } from "./types";

const DESCRIPTION_MAX_LENGTH = 2000;

/** Parse a free-text non-negative integer (display decimals). */
function parseInteger(raw: string): number | null {
  const trimmed = raw.trim();
  if (trimmed === "") return null;
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/**
 * Update the metric, or define a new one under one Idempotency-Key until the
 * create lands, so a retry after a timeout is not a second metric. Either way
 * every cached list of metrics is stale afterwards, whoever mounted the form.
 */
export function useSaveCustomMetric(existing: CustomMetricDto | undefined) {
  const post = useIdempotentPost();
  const queryClient = useQueryClient();
  return async (body: unknown) => {
    const saved = await (existing
      ? apiPatch<CustomMetricDto>(`/api/custom-metrics/${existing.id}`, body)
      : post<CustomMetricDto>("/api/custom-metrics", body));
    void queryClient.invalidateQueries({ queryKey: queryKeys.customMetrics() });
    return saved;
  };
}

interface CustomMetricFormProps {
  /** When set the form edits this metric; otherwise it defines a new one. */
  existing?: CustomMetricDto;
  onSuccess?: (saved: CustomMetricDto) => void;
  onCancel?: () => void;
  /**
   * When mounted inside a `<ResponsiveSheet>` the caller passes the sheet's
   * footer slot element here; the Cancel / Save row portals into it so the
   * bottom-sheet branch can sticky-pin it.
   */
  footerSlot?: HTMLElement | null;
  /** Whether the fields differ from what the form opened with. */
  onDirtyChange?: (dirty: boolean) => void;
}

/** What the form opens with: the edited metric, or an empty definition. */
export function metricFields(
  existing: CustomMetricDto | undefined,
  locale: Locale,
) {
  const text = (n: number | null | undefined) => formatDecimalEntry(n, locale);
  return {
    name: existing?.name ?? "",
    unit: existing?.unit ?? "",
    low: text(existing?.targetLow),
    high: text(existing?.targetHigh),
    decimals: text(existing?.decimals),
    description: existing?.description ?? "",
    correlationEnabled: existing?.correlationEnabled ?? false,
  };
}

type MetricFields = ReturnType<typeof metricFields>;

/** The create body of the fields; an empty optional field is left out. */
function metricBody(fields: MetricFields, locale: Locale) {
  const targetLow = parseDecimalEntry(fields.low, locale);
  const targetHigh = parseDecimalEntry(fields.high, locale);
  const decimals = parseInteger(fields.decimals);
  const description = fields.description.trim();
  return {
    name: fields.name.trim(),
    unit: fields.unit.trim(),
    ...(targetLow !== null && { targetLow }),
    ...(targetHigh !== null && { targetHigh }),
    ...(decimals !== null && { decimals }),
    ...(description && { description }),
    correlationEnabled: fields.correlationEnabled,
  };
}

/**
 * What a save sends: the whole definition for a new metric, and for an edit
 * what changed, with `null` for an optional field the person emptied.
 */
export function metricSaveBody(
  seed: MetricFields,
  fields: MetricFields,
  editing: boolean,
  locale: Locale,
) {
  const body = metricBody(fields, locale);
  return editing
    ? changedFields(metricBody(seed, locale), body, [
        "targetLow",
        "targetHigh",
        "decimals",
        "description",
      ])
    : body;
}

/** The key of what is wrong with the typed numbers, or null. */
function numberError(
  { low, high, decimals }: MetricFields,
  locale: Locale,
): string | null {
  const range = readRangeEntry(low, high, locale);
  if (range === "order") return "customMetrics.form.rangeOrderError";
  const unreadable =
    range === "unreadable" ||
    (decimals.trim() !== "" && parseInteger(decimals) === null);
  return unreadable ? "customMetrics.entry.valueError" : null;
}

/**
 * The sentence for a refused save. A name clash is read by its code: a 409
 * can also be the first save still running under the same key.
 */
function saveRefusal(err: unknown, t: (key: string) => string): string {
  return err instanceof ApiError &&
    err.meta?.errorCode === "customMetric.name_taken"
    ? t("customMetrics.form.nameTaken")
    : localizedApiError(err, t, "customMetrics.form.saveError");
}

/**
 * v1.25.5 — define or edit a custom metric.
 *
 * A metric is the feature's reusable definition: free-text name + unit, an
 * optional target window (set ONCE), optional display decimals, and an optional
 * description. Mirrors the biomarker form; numeric-only, no qualitative path.
 */
export function CustomMetricForm({
  existing,
  onSuccess,
  onCancel,
  footerSlot,
  onDirtyChange,
}: CustomMetricFormProps) {
  const { t, locale } = useTranslations();
  const formId = useId();

  const [seed] = useState(() => metricFields(existing, locale));
  const [name, setName] = useState(seed.name);
  const [unit, setUnit] = useState(seed.unit);
  const [low, setLow] = useState(seed.low);
  const [high, setHigh] = useState(seed.high);
  const [decimals, setDecimals] = useState(seed.decimals);
  const [description, setDescription] = useState(seed.description);
  const [correlationEnabled, setCorrelationEnabled] = useState(
    seed.correlationEnabled,
  );
  const fields: MetricFields = {
    name,
    unit,
    low,
    high,
    decimals,
    description,
    correlationEnabled,
  };
  const dirty = JSON.stringify(fields) !== JSON.stringify(seed);
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = useSaveCustomMetric(existing);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !unit.trim()) {
      setError(t("customMetrics.form.requiredError"));
      return;
    }

    const problem = numberError(fields, locale);
    if (problem !== null) {
      setError(t(problem));
      return;
    }

    setSubmitting(true);
    try {
      const saved = await save(
        metricSaveBody(seed, fields, Boolean(existing), locale),
      );
      toast.success(
        existing
          ? t("customMetrics.form.updatedToast")
          : t("customMetrics.form.savedToast"),
      );
      onSuccess?.(saved);
    } catch (err) {
      setError(saveRefusal(err, t));
    } finally {
      setSubmitting(false);
    }
  }

  const footerNode = (
    <ActionPair>
      {onCancel ? (
        <Button
          type="button"
          variant="outline"
          onClick={onCancel}
          disabled={submitting}
        >
          {t("common.cancel")}
        </Button>
      ) : null}
      <Button type="submit" form={formId} disabled={submitting}>
        {submitting ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        ) : null}
        {t("customMetrics.form.save")}
      </Button>
    </ActionPair>
  );

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="custom-metric-name">
            {t("customMetrics.form.name")}
          </Label>
          <Input
            id="custom-metric-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("customMetrics.form.namePlaceholder")}
            maxLength={120}
            autoFocus
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="custom-metric-unit">
            {t("customMetrics.form.unit")}
          </Label>
          <Input
            id="custom-metric-unit"
            value={unit}
            onChange={(e) => setUnit(e.target.value)}
            placeholder={t("customMetrics.form.unitPlaceholder")}
            maxLength={40}
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="custom-metric-decimals">
            {t("customMetrics.form.decimals")}
          </Label>
          <Input
            id="custom-metric-decimals"
            inputMode="numeric"
            value={decimals}
            onChange={(e) => setDecimals(e.target.value)}
            placeholder={t("customMetrics.form.decimalsPlaceholder")}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="custom-metric-low">
            {t("customMetrics.form.targetLow")}
          </Label>
          <Input
            id="custom-metric-low"
            inputMode="decimal"
            value={low}
            onChange={(e) => setLow(e.target.value)}
            placeholder={t("customMetrics.form.targetLowPlaceholder")}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="custom-metric-high">
            {t("customMetrics.form.targetHigh")}
          </Label>
          <Input
            id="custom-metric-high"
            inputMode="decimal"
            value={high}
            onChange={(e) => setHigh(e.target.value)}
            placeholder={t("customMetrics.form.targetHighPlaceholder")}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="custom-metric-description">
            {t("customMetrics.form.description")}
          </Label>
          <Textarea
            id="custom-metric-description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            placeholder={t("customMetrics.form.descriptionPlaceholder")}
            maxLength={DESCRIPTION_MAX_LENGTH}
            rows={2}
          />
        </div>
        <SwitchRow
          className="sm:col-span-2"
          label={t("customMetrics.form.correlationEnabled")}
          description={t("customMetrics.form.correlationEnabledHint")}
          id="custom-metric-correlation-enabled"
          checked={correlationEnabled}
          onCheckedChange={setCorrelationEnabled}
        />
      </div>

      <p className="text-muted-foreground text-xs">
        {t("customMetrics.form.targetHint")}
      </p>

      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}

      {footerSlot ? (
        createPortal(footerNode, footerSlot)
      ) : (
        <div className="flex justify-end gap-2">{footerNode}</div>
      )}
    </form>
  );
}
