"use client";

import { useState } from "react";

import { MeasurementForm } from "@/components/dashboard/quick-entry-forms.lazy";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import type { MeasurementReminder } from "@/hooks/use-measurement-reminders";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The value-capture sheet: a reminder linked to a measurement opens the real
 * form with its type filled in, so completing it logs a reading. Open while
 * `reminder` is set.
 */
export function CaptureSheet({
  reminder,
  onClose,
  onSuccess,
}: {
  reminder: MeasurementReminder | null;
  onClose: () => void;
  onSuccess: () => void;
}) {
  const { t } = useTranslations();
  const [footerEl, setFooterEl] = useState<HTMLDivElement | null>(null);
  return (
    <ResponsiveSheet
      open={reminder !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t("measurementReminders.capture.title")}
      note={t("measurementReminders.capture.description")}
      footer={<div ref={setFooterEl} className="flex w-full" />}
    >
      {reminder && (
        <MeasurementForm
          defaultType={reminder.measurementType ?? undefined}
          onSuccess={onSuccess}
          onCancel={onClose}
          footerSlot={footerEl}
        />
      )}
    </ResponsiveSheet>
  );
}
