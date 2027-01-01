import { seriesColorsFor } from "@/components/measurements/measurement-type-colors";

interface Side {
  min: number;
  max: number;
}

/**
 * The target zones of a blood-pressure chart, one per side that has a band: a
 * child's record can hold an own systolic goal and nothing beside it. Each
 * zone takes its series' colour, so a zone and its line agree.
 */
export function bpTargetZones(
  systolic: Side | null,
  diastolic: Side | null,
  t: (key: string) => string,
) {
  const colors = seriesColorsFor(["BLOOD_PRESSURE_SYS", "BLOOD_PRESSURE_DIA"]);
  const zones = [systolic, diastolic].flatMap((side, index) =>
    side
      ? [
          {
            min: side.min,
            max: side.max,
            color: colors[index],
            opacity: 0.21,
            label: t(index === 0 ? "charts.systolic" : "charts.diastolic"),
            textColor: colors[index],
            lineOpacity: 0.24,
          },
        ]
      : [],
  );
  return zones.length > 0 ? zones : undefined;
}
