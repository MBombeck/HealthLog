"use client";

/**
 * The two "when am I told?" rows of the supply summary: the minimum stock the
 * person sets for this medication (#2248), and the link to the account's
 * low-stock notification.
 */
import { useId, useState, type FormEvent } from "react";
import Link from "next/link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FieldGroup } from "@/components/ui/field-group";
import { InlineAction } from "@/components/ui/inline-action";
import { Input } from "@/components/ui/input";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import { apiGet, apiPut } from "@/lib/api/api-fetch";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";
import { MINIMUM_STOCK_DOSES_MAX } from "@/lib/medications/minimum-stock";
import { queryKeys } from "@/lib/query-keys";

interface MinimumStockProps {
  medicationId: string;
  /** Whole doses; null = none set. */
  minimumStockDoses: number | null;
}

/** The minimum, its notice while the stock is short, and its edit. */
export function MinimumStockRow({
  belowMinimumStock,
  ...minimum
}: MinimumStockProps & { belowMinimumStock: boolean }) {
  const { t } = useTranslations();
  const [open, setOpen] = useState(false);
  const { minimumStockDoses } = minimum;
  return (
    <div
      className="flex items-center justify-between gap-3 py-3"
      data-slot="inventory-minimum-row"
    >
      <p className="text-foreground text-sm font-medium">
        {minimumStockDoses === null
          ? t("medications.detail.bestand.minimumNone")
          : t("medications.detail.bestand.minimumValue", {
              count: minimumStockDoses,
            })}
        {belowMinimumStock && (
          <span
            className="text-warning block text-xs"
            data-slot="inventory-below-minimum"
          >
            {t("medications.detail.bestand.minimumBelow")}
          </span>
        )}
      </p>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        className="min-h-11 shrink-0 sm:min-h-9"
        aria-label={`${t("common.edit")}: ${t("medications.detail.bestand.minimumTitle")}`}
        data-slot="inventory-minimum-edit"
      >
        {t("common.edit")}
      </Button>
      {open && (
        <MinimumStockSheet {...minimum} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

function MinimumStockSheet({
  medicationId,
  minimumStockDoses,
  onClose,
}: MinimumStockProps & { onClose: () => void }) {
  const { t } = useTranslations();
  const queryClient = useQueryClient();
  const [value, setValue] = useState(minimumStockDoses?.toString() ?? "");
  const [busy, setBusy] = useState(false);
  const formId = useId();

  const parsed = value.trim() === "" ? null : Number(value);
  const valid =
    parsed === null ||
    (Number.isInteger(parsed) &&
      parsed >= 1 &&
      parsed <= MINIMUM_STOCK_DOSES_MAX);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    setBusy(true);
    try {
      await apiPut(`/api/medications/${medicationId}`, {
        minimumStockDoses: parsed,
      });
      // The prefix covers the list, the detail and the supply read.
      await queryClient.invalidateQueries({
        queryKey: queryKeys.medications(),
      });
      toast.success(t("common.saved"));
      onClose();
    } catch (failure) {
      showErrorToast(t("medications.detail.bestand.packagingFailed"), {
        cause: failure,
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <ResponsiveSheet
      open
      onOpenChange={(next) => !next && onClose()}
      title={t("medications.detail.bestand.minimumTitle")}
      description={t("medications.detail.bestand.minimumHelper")}
      footer={
        <>
          <Button
            type="button"
            variant="outline"
            onClick={onClose}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" form={formId} disabled={!valid || busy}>
            {busy && (
              <Loader2
                aria-hidden="true"
                className="h-4 w-4 animate-spin motion-reduce:animate-none"
              />
            )}
            {t("common.save")}
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="space-y-4">
        <FieldGroup
          htmlFor="minimum-stock-doses"
          label={t("medications.detail.bestand.minimumLabel")}
        >
          <Input
            id="minimum-stock-doses"
            type="number"
            inputMode="numeric"
            min={1}
            max={MINIMUM_STOCK_DOSES_MAX}
            step={1}
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            aria-invalid={!valid || undefined}
          />
        </FieldGroup>
      </form>
    </ResponsiveSheet>
  );
}

/**
 * v1.16.11 — cross-link to the account's low-stock notification: the
 * threshold lives in Settings → Notifications, but the question "when will it
 * warn me?" comes up where the stock lives. `/settings` is not a shared-record
 * destination, so the link is withheld under a switch rather than opening onto
 * the "not part of what was shared" panel.
 */
export function LowStockSettingsLink() {
  const { t } = useTranslations();
  const { inSharedRecord } = useRecordCapabilities();
  // Same shared key + cache the cards read. Null on failure falls back to the
  // server default (7 days).
  const { data: thresholds } = useQuery({
    queryKey: queryKeys.settingsReminderThresholds(),
    queryFn: async () => {
      try {
        return await apiGet<{
          lateMinutes: number;
          missedMinutes: number;
          lowStockRunwayDays: number | null;
        }>("/api/settings/reminder-thresholds");
      } catch {
        return null;
      }
    },
    staleTime: 5 * 60 * 1000,
  });
  if (inSharedRecord) return null;
  const days = thresholds == null ? 7 : thresholds.lowStockRunwayDays;
  return (
    <div className="py-2">
      <InlineAction asChild tone="muted">
        <Link
          href="/settings/notifications#low-stock"
          data-slot="inventory-low-stock-link"
        >
          {days !== null
            ? t("medications.detail.bestand.lowStockLinkOn", { days })
            : t("medications.detail.bestand.lowStockLinkOff")}
        </Link>
      </InlineAction>
    </div>
  );
}
