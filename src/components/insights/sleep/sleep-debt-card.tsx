"use client";

import { Moon } from "lucide-react";

import { useTranslations } from "@/lib/i18n/context";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { InfoPopover } from "@/components/ui/info-popover";
import { TileHeader } from "@/components/insights/tile-header";
import { LearningGate } from "@/components/ui/learning-gate";
import { MEASUREMENT_SOURCE_SETTINGS_LABEL_KEYS } from "@/lib/i18n/source-labels";
import type { SleepDebtDto } from "./use-sleep-rhythm";

/** Whole hours + minutes from a minute total, for the headline figure. */
function hoursMinutes(totalMinutes: number): {
  hours: number;
  minutes: number;
} {
  const hours = Math.floor(totalMinutes / 60);
  const minutes = Math.round(totalMinutes - hours * 60);
  return { hours, minutes };
}

/**
 * v1.17.0 — sleep-debt headline.
 *
 * The outstanding balance between sleep need and sleep obtained over the
 * rolling window — a night below need adds to it, a night above need pays it
 * down (v1.19.0 replaced the summed shortfall with this running balance; the
 * copy follows the arithmetic). Under the night threshold it shows the calm
 * `partial`
 * state ("still learning — N more nights") and never asserts a total off thin
 * data. Mobile-first: a single readable figure + one line of grounded context.
 *
 * When the user's `sleepDebt` source ladder selects a device's own debt
 * (`debt.source` is the device), the figure is the device's and the context
 * line names it; the card is otherwise the same.
 */
export function SleepDebtCard({ debt }: { debt: SleepDebtDto }) {
  const { t } = useTranslations();

  if (debt.state === "partial") {
    return (
      <Card>
        <CardHeader>
          {/* v1.25.0 — when the active source on the user's sleep-debt ladder
              is our own COMPUTED engine (every user today, until a provider
              ships a native debt), explain what the figure means and that it
              differs from a wearable's native number. */}
          <TileHeader
            icon={Moon}
            title={t("insights.sleep.debt.title")}
            right={
              debt.source === "COMPUTED" ? (
                <InfoPopover content={t("insights.sleep.debt.computedInfo")} />
              ) : undefined
            }
          />
        </CardHeader>
        <CardContent>
          <LearningGate
            message={t("insights.sleep.debt.learning", {
              counted: debt.nightsCounted,
              remaining: debt.nightsUntilReady,
            })}
          />
        </CardContent>
      </Card>
    );
  }

  const { hours, minutes } = hoursMinutes(debt.debtMinutes);
  const isClear = debt.debtMinutes === 0;

  return (
    <Card>
      <CardHeader>
        {/* v1.25.0 — the resolved full-debt card is the common case and the
            place the figure most needs context: explain the COMPUTED engine
            and that it differs from a wearable's native number here too, not
            only in the still-learning `partial` state above. The (i) also
            names the window the balance runs over; a device's own debt is
            one record's figure, so there it names the device instead. */}
        <TileHeader
          icon={Moon}
          title={t("insights.sleep.debt.title")}
          right={
            <InfoPopover
              content={
                debt.source !== "COMPUTED" ? (
                  t(MEASUREMENT_SOURCE_SETTINGS_LABEL_KEYS[debt.source])
                ) : (
                  <>
                    <span className="block">
                      {isClear
                        ? t("insights.sleep.debt.clearCaption", {
                            nights: debt.windowNights,
                          })
                        : t("insights.sleep.debt.caption", {
                            nights: debt.windowNights,
                          })}
                    </span>
                    <span className="mt-2 block">
                      {t("insights.sleep.debt.computedInfo")}
                    </span>
                  </>
                )
              }
            />
          }
        />
      </CardHeader>
      <CardContent>
        <p className="text-2xl font-semibold tabular-nums">
          {isClear
            ? t("insights.sleep.debt.clearValue")
            : t("insights.sleep.debt.value", { hours, minutes })}
        </p>
      </CardContent>
    </Card>
  );
}
