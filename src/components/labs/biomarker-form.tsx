"use client";

import { labUnitDisplay } from "@/lib/labs/dimensionless";
import dynamic from "next/dynamic";
import { useId, useState } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { ActionPair } from "@/components/ui/action-pair";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ConfirmDialog } from "@/components/ui/confirm-button";
import { ApiError, apiPost, apiPut } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import {
  BIOMARKER_CATALOG,
  BIOMARKER_PANELS,
} from "@/lib/labs/biomarker-catalog";
import type { Locale } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import { readableBound } from "@/lib/labs/reference-range";
import {
  formatDecimalEntry,
  readRangeEntry,
} from "@/lib/measurements/entry-units";

import {
  buildBiomarkerBody,
  formUnit,
  unitConverts,
} from "./biomarker-form-body";
import { BiomarkerPanelField } from "./biomarker-panel-field";
import type { UnitChangeQuestion } from "./biomarker-unit-change-dialog";
import { LabUnitInput } from "./lab-unit-input";
import type { BiomarkerDto } from "./types";

const BiomarkerUnitChangeDialog = dynamic(
  () =>
    import("./biomarker-unit-change-dialog").then(
      (m) => m.BiomarkerUnitChangeDialog,
    ),
  { ssr: false },
);

const CONTEXT_MAX_LENGTH = 2000;

const RANGE_ERROR_KEYS = {
  unreadable: "customMetrics.entry.valueError",
  order: "labs.biomarker.form.rangeOrderError",
} as const;

/**
 * How many numbers would take the unit, when the server asks before giving a
 * marker without a unit its first one (`biomarkers.unit.confirmStamp`).
 */
function stampCount(err: unknown): number | null {
  if (!(err instanceof ApiError) || err.status !== 409) return null;
  if (err.meta?.errorCode !== "biomarkers.unit.confirmStamp") return null;
  const count = err.meta.readingCount;
  return typeof count === "number" ? count : null;
}

/**
 * What a unit change would do to the stored values, when the server asks
 * before making it (422 `biomarkers.unit.locked` with `conversion`).
 */
function unitChangeQuestion(err: unknown): UnitChangeQuestion | null {
  if (!(err instanceof ApiError)) return null;
  if (err.meta?.errorCode !== "biomarkers.unit.locked") return null;
  const conversion = err.meta.conversion as
    Omit<UnitChangeQuestion, "count"> | undefined;
  if (!conversion) return null;
  return { ...conversion, count: Number(err.meta.readingCount) };
}

/**
 * The save of the marker form, and the questions it can raise. A marker
 * without a unit given one while numbers are linked. The server asks first
 * (409 `biomarkers.unit.confirmStamp` with the count, see the PUT route), the
 * stamp cannot be taken back, so the form says how many values take the unit
 * and sends the edit again only on a yes. A marker with a unit given another
 * one asks in the same way: its values are converted with it.
 */
function useBiomarkerSave(
  existing: BiomarkerDto | undefined,
  onSuccess: ((saved: BiomarkerDto) => void) | undefined,
) {
  const { t } = useTranslations();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stamp, setStamp] = useState<{ body: object; count: number } | null>(
    null,
  );
  const [change, setChange] = useState<{
    body: object;
    question: UnitChangeQuestion;
  } | null>(null);

  async function save(body: object) {
    setSubmitting(true);
    try {
      const saved = existing
        ? await apiPut<BiomarkerDto>(`/api/biomarkers/${existing.id}`, body)
        : await apiPost<BiomarkerDto>("/api/biomarkers", body);
      toast.success(t("common.saved"));
      onSuccess?.(saved);
    } catch (err) {
      const count = stampCount(err);
      if (count !== null) {
        setStamp({ body, count });
        return;
      }
      const question = unitChangeQuestion(err);
      if (question) {
        setChange({ body, question });
        return;
      }
      setError(localizedApiError(err, t, "common.saveFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  const unitDialog = (rawUnit: string) => {
    const unit = labUnitDisplay(rawUnit);
    return change ? (
      <BiomarkerUnitChangeDialog
        question={change.question}
        to={rawUnit}
        onClose={() => setChange(null)}
        onConfirm={(factor) => {
          setChange(null);
          void save({
            ...change.body,
            unitConversion: { from: change.question.from, factor },
          });
        }}
      />
    ) : (
      <ConfirmDialog
        open={stamp !== null}
        onOpenChange={(open) => {
          if (!open) setStamp(null);
        }}
        slot="biomarker-unit-stamp"
        title={t("labs.biomarker.form.unitStampTitle", { unit })}
        body={t("labs.biomarker.form.unitStampBody", {
          count: stamp?.count ?? 0,
          unit,
        })}
        confirmLabel={t("labs.biomarker.form.unitStampConfirm")}
        onConfirm={() => {
          const pending = stamp;
          setStamp(null);
          if (pending) void save({ ...pending.body, confirmUnitStamp: true });
        }}
      />
    );
  };

  return { submitting, error, setError, save, unitDialog };
}

/** What a bound's field opens with. */
function boundSeed(bound: number | null | undefined, locale: Locale): string {
  return formatDecimalEntry(
    bound == null ? bound : readableBound(bound),
    locale,
  );
}

/** The range as entered; an untouched bound is the stored one, every digit. */
function readRange(
  lower: string,
  upper: string,
  existing: BiomarkerDto | undefined,
  locale: Locale,
) {
  const range = readRangeEntry(lower, upper, locale);
  if (typeof range === "string") return range;
  const stored = (entry: string, bound: number | null | undefined) =>
    bound != null && entry === boundSeed(bound, locale) ? bound : null;
  return {
    low: stored(lower, existing?.lowerBound) ?? range.low,
    high: stored(upper, existing?.upperBound) ?? range.high,
  };
}

interface BiomarkerFormProps {
  /** When set the form edits this marker; otherwise it defines a new one. */
  existing?: BiomarkerDto;
  onSuccess?: (saved: BiomarkerDto) => void;
  onCancel?: () => void;
  /**
   * When mounted inside a `<ResponsiveSheet>` the caller passes the sheet's
   * footer slot element here; the Cancel / Save row portals into it so the
   * bottom-sheet branch can sticky-pin it. The Save button stays tied to the
   * `<form>` via the HTML `form` attribute.
   */
  footerSlot?: HTMLElement | null;
}

/**
 * v1.18.1 — define or edit a Biomarker catalog entry.
 *
 * A marker is the Labs feature's reusable definition: name, unit, reference
 * bounds (set ONCE, never re-entered per reading), and an optional context
 * note. When defining a new marker the user can seed the fields from the
 * common-panel catalog (a `<Select>` grouped by panel) or fill them by hand.
 * Either bound is optional (a marker may report only an upper bound, e.g.
 * LDL < 116).
 */
export function BiomarkerForm({
  existing,
  onSuccess,
  onCancel,
  footerSlot,
}: BiomarkerFormProps) {
  const { t, locale } = useTranslations();
  const formId = useId();
  const unitHintId = unitConverts(existing) ? `${formId}-unit-hint` : undefined;

  const [name, setName] = useState(existing?.name ?? "");
  const [unit, setUnit] = useState(existing ? formUnit(existing.unit) : "");
  const [lower, setLower] = useState(boundSeed(existing?.lowerBound, locale));
  const [upper, setUpper] = useState(boundSeed(existing?.upperBound, locale));
  const [panel, setPanel] = useState(existing?.panel ?? "");
  const [context, setContext] = useState(existing?.context ?? "");
  const { submitting, error, setError, save, unitDialog } = useBiomarkerSave(
    existing,
    onSuccess,
  );

  function applySeed(slug: string) {
    const seed = BIOMARKER_CATALOG.find((s) => s.slug === slug);
    if (!seed) return;
    setName(t(`labs.catalog.${seed.slug}`).replace(/\u00a0/g, " "));
    setUnit(seed.unit);
    setLower(formatDecimalEntry(seed.lowerBound, locale));
    setUpper(formatDecimalEntry(seed.upperBound, locale));
    setPanel(t(`labs.catalog.panel.${seed.panel}`));
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);

    if (!name.trim() || !unit.trim()) {
      setError(t("labs.biomarker.form.requiredError"));
      return;
    }

    const range = readRange(lower, upper, existing, locale);
    if (typeof range === "string") {
      setError(t(RANGE_ERROR_KEYS[range]));
      return;
    }

    await save(
      buildBiomarkerBody(
        { name, unit, lower: range.low, upper: range.high, panel, context },
        existing ?? null,
      ),
    );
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
        {t("labs.biomarker.form.save")}
      </Button>
    </ActionPair>
  );

  return (
    <form id={formId} onSubmit={handleSubmit} className="space-y-4">
      {!existing ? (
        <div className="space-y-1.5">
          <Label htmlFor="biomarker-seed" optional>
            {t("labs.biomarker.form.seedLabel")}
          </Label>
          <Select onValueChange={applySeed}>
            <SelectTrigger id="biomarker-seed" className="w-full">
              <SelectValue
                placeholder={t("labs.biomarker.form.seedPlaceholder")}
              />
            </SelectTrigger>
            <SelectContent>
              {BIOMARKER_PANELS.map((panelKey) => {
                const items = BIOMARKER_CATALOG.filter(
                  (s) => s.panel === panelKey,
                );
                if (items.length === 0) return null;
                return (
                  <SelectGroup key={panelKey}>
                    <SelectLabel>
                      {t(`labs.catalog.panel.${panelKey}`)}
                    </SelectLabel>
                    {items.map((s) => (
                      <SelectItem key={s.slug} value={s.slug}>
                        {t(`labs.catalog.${s.slug}`)}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                );
              })}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-xs">
            {t("labs.biomarker.form.seedHint")}
          </p>
        </div>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-2">
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="biomarker-name">
            {t("labs.biomarker.form.name")}
          </Label>
          <Input
            id="biomarker-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("labs.biomarker.form.namePlaceholder")}
            maxLength={120}
            autoFocus
            required
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="biomarker-unit">
            {t("labs.biomarker.form.unit")}
          </Label>
          <LabUnitInput
            id="biomarker-unit"
            value={unit}
            onChange={setUnit}
            placeholder={t("labs.biomarker.form.unitPlaceholder")}
            maxLength={40}
            required
            aria-describedby={unitHintId}
          />
          {unitHintId ? (
            <p id={unitHintId} className="text-muted-foreground text-xs">
              {t("labs.biomarker.form.unitLockedHint")}
            </p>
          ) : null}
        </div>
        <BiomarkerPanelField value={panel} onChange={setPanel} />
        <div className="space-y-1.5">
          <Label htmlFor="biomarker-lower">
            {t("labs.biomarker.form.lowerBound")}
          </Label>
          <Input
            id="biomarker-lower"
            inputMode="decimal"
            value={lower}
            onChange={(e) => setLower(e.target.value)}
            placeholder={t("labs.biomarker.form.lowerPlaceholder")}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="biomarker-upper">
            {t("labs.biomarker.form.upperBound")}
          </Label>
          <Input
            id="biomarker-upper"
            inputMode="decimal"
            value={upper}
            onChange={(e) => setUpper(e.target.value)}
            placeholder={t("labs.biomarker.form.upperPlaceholder")}
          />
        </div>
        <div className="space-y-1.5 sm:col-span-2">
          <Label htmlFor="biomarker-context">
            {t("labs.biomarker.form.context")}
          </Label>
          <Textarea
            id="biomarker-context"
            value={context}
            onChange={(e) => setContext(e.target.value)}
            placeholder={t("labs.biomarker.form.contextPlaceholder")}
            maxLength={CONTEXT_MAX_LENGTH}
            rows={2}
          />
        </div>
      </div>

      <p className="text-muted-foreground text-xs">
        {t("labs.biomarker.form.rangeHint")}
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

      {unitDialog(unit.trim())}
    </form>
  );
}
