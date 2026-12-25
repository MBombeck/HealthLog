import { Check, Loader2, SkipForward } from "lucide-react";

import { Button } from "@/components/ui/button";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { slotLabel, type TakeSlot } from "@/lib/medications/dose-state/pill";

/**
 * A table row's take and skip. Icons only, so the dose the buttons record
 * stands beside them as its time when the row shows another one, and is part
 * of both accessible names.
 */
export function TableIntakeActions({
  name,
  slot,
  intakeLoading,
  onRecordIntake,
}: {
  name: string;
  slot: TakeSlot | null;
  intakeLoading: string | null;
  onRecordIntake: (skipped: boolean) => void;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  return (
    <div className="flex items-center gap-1.5">
      <Button
        size="icon"
        className="size-11 sm:size-9"
        onClick={() => onRecordIntake(false)}
        disabled={!!intakeLoading}
        aria-label={slotLabel(
          t(
            slot?.binding === "extra"
              ? "medications.dose.action.takeExtraFor"
              : "medications.dose.action.takeFor",
            { name },
          ),
          slot,
          fmt.time,
        )}
      >
        {intakeLoading === "take" ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <Check className="h-4 w-4" />
        )}
      </Button>
      <Button
        size="icon"
        variant="outline"
        className="size-11 sm:size-9"
        onClick={() => onRecordIntake(true)}
        disabled={!!intakeLoading}
        aria-label={slotLabel(
          t("medications.dose.action.skipFor", { name }),
          slot,
          fmt.time,
        )}
      >
        {intakeLoading === "skip" ? (
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <SkipForward className="h-4 w-4" />
        )}
      </Button>
      {slot?.named ? (
        <span
          className="text-foreground text-xs tabular-nums"
          data-slot="medication-intake-named-slot"
          aria-hidden="true"
        >
          {fmt.time(slot.at)}
        </span>
      ) : null}
    </div>
  );
}
