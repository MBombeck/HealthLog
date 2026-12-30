"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { useTranslations } from "@/lib/i18n/context";

import { RangeFields } from "./range-fields";
import type { RangeLimits } from "./range-picker";
import type { TimelineRange } from "./timeline-url";

/** The phone's range sheet: the fields, "Apply", and the way back. */
export function RangeSheet({
  open,
  onOpenChange,
  initialRange,
  today,
  dataFrom,
  onApply,
  onClear,
}: RangeLimits & {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  initialRange: TimelineRange;
  onApply: (range: TimelineRange) => void;
  /** Back to the whole record; offered only while a range is chosen. */
  onClear: (() => void) | null;
}) {
  const { t } = useTranslations();
  const [draft, setDraft] = useState(initialRange);
  // The draft starts over each time the sheet opens.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setDraft(initialRange);
  }
  return (
    <ResponsiveSheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("timeline.range.open")}
      footer={
        <>
          {onClear && (
            <Button
              variant="outline"
              className="min-h-11"
              data-slot="timeline-range-clear"
              onClick={() => {
                onClear();
                onOpenChange(false);
              }}
            >
              {t("timeline.range.clear")}
            </Button>
          )}
          <Button
            className="min-h-11"
            data-slot="timeline-range-apply"
            onClick={() => {
              onApply(draft);
              onOpenChange(false);
            }}
          >
            {t("timeline.range.apply")}
          </Button>
        </>
      }
    >
      <RangeFields
        range={draft}
        today={today}
        dataFrom={dataFrom}
        onChange={setDraft}
      />
    </ResponsiveSheet>
  );
}
