"use client";

import { Activity, Gauge, Moon, Wind } from "lucide-react";

import { DeviceScoreTile } from "@/components/insights/device-score-tile";
import { SectionHeading } from "@/components/ui/section-heading";
import { useInsightsAnalytics } from "@/hooks/use-insights-analytics";
import { useTranslations } from "@/lib/i18n/context";
import { MEASUREMENT_TYPE_LABEL_KEYS } from "@/lib/measurements/type-label-keys";
import { PAP_TYPES } from "@/lib/sleep/pap-nights";

const ICONS = {
  PAP_USAGE: Moon,
  PAP_AHI: Activity,
  PAP_LEAK: Wind,
  PAP_PRESSURE: Gauge,
} as const;

/**
 * What the sleep apnea device reported, one tile per figure that has values;
 * nothing at all on a record without any. The figures stand as the device
 * states them: no target, no verdict, and a night without a value has no
 * point, never a zero.
 */
export function SleepApneaSection() {
  const { t } = useTranslations();
  const { data } = useInsightsAnalytics("SLEEP_DURATION");
  const summaries = data?.summaries;
  const present = PAP_TYPES.filter(
    (type) => (summaries?.[type]?.count ?? 0) > 0,
  );
  if (!summaries || present.length === 0) return null;

  return (
    <section data-slot="sleep-apnea-section" className="space-y-3">
      <SectionHeading
        icon={Wind}
        title={t("reportSelection.groupSleepApnea")}
      />
      <div className="card-grid-2 grid gap-4">
        {present.map((type) => (
          <DeviceScoreTile
            key={type}
            type={type}
            summary={summaries[type]}
            title={t(MEASUREMENT_TYPE_LABEL_KEYS[type])}
            icon={ICONS[type]}
            fractionDigits={1}
          />
        ))}
      </div>
    </section>
  );
}
