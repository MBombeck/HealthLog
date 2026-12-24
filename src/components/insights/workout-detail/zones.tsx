"use client";

import { Gauge } from "lucide-react";

import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { InfoPopover } from "@/components/ui/info-popover";
import { TileHeader } from "@/components/insights/tile-header";
import { useTranslations } from "@/lib/i18n/context";
import { cn } from "@/lib/utils";
import { shownZones, type ShownZones } from "@/lib/workouts/shown-zones";
import { zoneColour } from "@/lib/workouts/zone-colour";
import type { WorkoutDetailPayload } from "@/hooks/use-workouts";

/** One cell per zone; more than five take two rows on a phone. */
const GRID_BY_COUNT: Readonly<Record<number, string>> = {
  3: "grid-cols-3",
  4: "grid-cols-4",
  5: "grid-cols-5",
  6: "grid-cols-3 sm:grid-cols-6",
  7: "grid-cols-4 sm:grid-cols-7",
  8: "grid-cols-4 sm:grid-cols-8",
  9: "grid-cols-5 sm:grid-cols-9",
};

const APPLE_CAPTION_KEYS = {
  system: "insights.workouts.detail.zonesCaptionAppleSystem",
  user: "insights.workouts.detail.zonesCaptionAppleUser",
  app: "insights.workouts.detail.zonesCaptionAppleApp",
} as const;

/** Whose zones these are, behind the (i); the computed ones need no word. */
function zonesCaption(
  zones: ShownZones,
  t: ReturnType<typeof useTranslations>["t"],
): string | null {
  if (zones.setBy) return t(APPLE_CAPTION_KEYS[zones.setBy]);
  return zones.model === "whoop"
    ? t("insights.workouts.detail.zonesCaptionDevice")
    : null;
}

/** "137–148"; an open end reads "<137" or "169+". Null without a bound. */
function formatBounds(z: ShownZones["zones"][number]): string | null {
  const low = z.lowBpm != null ? Math.round(z.lowBpm) : null;
  const high = z.highBpm != null ? Math.round(z.highBpm) : null;
  if (low === null) return high === null ? null : `<${high}`;
  return high === null ? `${low}+` : `${low}–${high}`;
}

function formatMinutes(seconds: number): string {
  const m = Math.floor(seconds / 60);
  const s = Math.round(seconds % 60);
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export interface WorkoutDetailZonesProps {
  workout: WorkoutDetailPayload;
}

/**
 * Effort-zone distribution: a single horizontal stacked bar with minutes per
 * zone underneath, Apple's own zones where the workout has them. Descriptive
 * only: "how the effort was distributed", never a training prescription or
 * cardiac read (non-diagnostic standard). Returns `null` when zones could not
 * be derived (no profile age and no device zones).
 */
export function WorkoutDetailZones({ workout }: WorkoutDetailZonesProps) {
  const { t } = useTranslations();
  const zones = shownZones(workout.heartRateZones, workout.zones);
  if (!zones) return null;

  const total = zones.zones.reduce((sum, z) => sum + z.seconds, 0);
  if (total <= 0) return null;
  const caption = zonesCaption(zones, t);

  return (
    <Card data-slot="workout-detail-zones">
      <CardHeader>
        <TileHeader
          icon={Gauge}
          title={t("insights.workouts.detail.zonesTitle")}
          titleAs="h2"
          right={caption ? <InfoPopover content={caption} /> : undefined}
        />
      </CardHeader>
      <CardContent className="space-y-3">
        <div
          className="flex h-3 w-full overflow-hidden rounded-full"
          role="img"
          aria-label={t("insights.workouts.detail.zonesTitle")}
        >
          {zones.zones.map((z) =>
            z.seconds > 0 ? (
              <div
                key={z.zone}
                style={{
                  width: `${(z.seconds / total) * 100}%`,
                  backgroundColor: zoneColour(z.zone),
                }}
              />
            ) : null,
          )}
        </div>
        <div
          className={cn(
            "grid gap-x-1 gap-y-3 text-center",
            GRID_BY_COUNT[zones.zones.length] ?? "grid-cols-5",
          )}
        >
          {zones.zones.map((z) => (
            <div key={z.zone} className="flex flex-col items-center gap-1">
              <span
                aria-hidden="true"
                className="size-2 rounded-full"
                style={{ backgroundColor: zoneColour(z.zone) }}
              />
              <span className="text-xs font-medium">Z{z.zone}</span>
              <span className="text-muted-foreground text-xs tabular-nums">
                {formatMinutes(z.seconds)}
              </span>
              {formatBounds(z) ? (
                <span className="text-muted-foreground text-2xs tabular-nums">
                  {formatBounds(z)}
                </span>
              ) : null}
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
