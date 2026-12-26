/**
 * The plain-text answers `fetch` gives for the rows of the data inventory: a
 * metric, sleep, glucose, workouts, adherence and the domains without a value
 * of their own. Built only from figures the server-authoritative result
 * carried, each with its unit and its day on the person's calendar.
 */
import { fenceUserText } from "@/lib/ai/coach/data-fence";
import type { CoachLabReading } from "@/lib/ai/coach/labs-snapshot";
import { withUnit } from "@/lib/format/unit-join";
import { ownValue } from "@/lib/own-key";
import { mean } from "@/lib/stats/central";
import { round1 } from "./citation-text";

type Json = Record<string, unknown>;

function obj(value: unknown): Json {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Json)
    : {};
}

function list(value: unknown): Json[] {
  return Array.isArray(value) ? value.map(obj) : [];
}

function num(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : "";
}

const sentence = (parts: ReadonlyArray<string | null | false>): string =>
  parts.filter((p): p is string => typeof p === "string" && p !== "").join(" ");

/** Why a read came back empty, in words; never "no data" for older data. */
export function missText(label: string, result: unknown): string {
  const r = obj(result);
  const { count, lastDate } = obj(r.available);
  if (r.reason === "outside_window" && typeof lastDate === "string") {
    return `${label}: nothing in the last 30 days. The latest of ${num(count) ?? "its"} readings is from ${lastDate}.`;
  }
  if (r.reason === "module_disabled" || r.reason === "unavailable_in_scope") {
    return `${label}: not shared, the module is switched off or the person keeps it from the Coach.`;
  }
  if (r.reason === "retrieval_failed" || r.reason === "no_data_unconfirmed") {
    return `${label}: the record could not be read just now, so nothing can be said about it.`;
  }
  return `No recent ${label} data is on file.`;
}

/** One value column of a metric table: its name, its unit, its cell. */
interface ValueColumn {
  key: string;
  unit: string;
  index: number;
}

/** `systolic (mmHg)` → its key and unit; the day and count columns are not values. */
function valueColumns(data: Json): ValueColumn[] {
  const columns = Array.isArray(data.columns) ? data.columns : [];
  return columns.flatMap((name, index) => {
    if (index === 0 || typeof name !== "string" || name === "readings") {
      return [];
    }
    const match = /^(.*?)(?: \((.*)\))?$/.exec(name);
    return [{ key: match?.[1] ?? name, unit: match?.[2] ?? "", index }];
  });
}

/**
 * A metric's latest day and 30-day mean, from the table the Coach and the
 * charts read (`get_metric_table`). `total`: the metric adds up over a day, so
 * a day still running is said to be running and is left out of the mean, as in
 * every other average of it.
 */
export function metricText(
  label: string,
  result: unknown,
  options: {
    total: boolean;
    today: string;
    /** What a value without a unit is counted on ("of 5"). */
    scale?: string;
    band?: string | null;
  },
): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const data = obj(r.data);
  const columns = valueColumns(data);
  const rows = (Array.isArray(data.rows) ? data.rows : []).filter(
    (row): row is unknown[] =>
      Array.isArray(row) && columns.some((c) => num(row[c.index]) !== null),
  );
  const last = rows.at(-1);
  if (!last) return missText(label, result);

  const say = (value: number, column: ValueColumn): string => {
    const name = column.key === "value" ? "" : `${column.key} `;
    return `${name}${withUnit(value, column.unit || options.scale)}`;
  };
  const running = options.total && last[0] === options.today;
  const whole = running ? rows.slice(0, -1) : rows;
  const stats = obj(data.stats);
  const latest = columns.flatMap((c) => {
    const value = num(last[c.index]);
    return value === null ? [] : [say(value, c)];
  });
  const means = columns.flatMap((c) => {
    // The table's own mean, unless the running day has to leave it.
    const value = running
      ? mean(whole.flatMap((row) => num(row[c.index]) ?? []))
      : num(obj(ownValue(stats, c.key)).mean);
    return value === null ? [] : [say(running ? round1(value) : value, c)];
  });
  return sentence([
    `${label}: ${latest.join(", ")} on ${str(last[0])}${running ? ", the day still running" : ""}.`,
    means.length > 0 &&
      `Mean of the days in the last 30: ${means.join(", ")} (${whole.length} ${whole.length === 1 ? "day" : "days"}).`,
    options.band ?? null,
  ]);
}

/** Glucose per meal context, and the 30-day panel when it is computed. */
export function glucoseText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const data = obj(r.data);
  const unit = str(data.unit);
  const contexts = Object.entries(obj(data.byContext)).flatMap(
    ([context, series]) => {
      const day = list(obj(series).recent).at(-1);
      const dayValue = num(day?.value);
      if (day && dayValue !== null) {
        const shown = withUnit(dayValue, unit);
        return [`${context} ${shown} on ${str(day.date)}`];
      }
      const week = list(obj(series).weekly).at(-1);
      const weekValue = num(week?.mean);
      if (!week || weekValue === null) return [];
      const shown = withUnit(weekValue, unit);
      return [`${context} ${shown} in week ${str(week.weekISO)}`];
    },
  );
  const clinical = obj(data.clinical);
  const average = num(clinical.meanInRange);
  const tir = num(clinical.tirPercent);
  const range = obj(clinical.tirRange);
  return sentence([
    `${label}, mean of the latest day by meal context: ${contexts.join("; ")}.`,
    average !== null &&
      `Last 30 days: mean ${withUnit(average, unit)} over ${num(clinical.readingCount) ?? 0} readings${
        tir !== null
          ? `, ${tir}% between ${num(range.low)} and ${withUnit(num(range.high) ?? 0, unit)}`
          : ""
      }.`,
  ]);
}

/** How many sessions, how long, and the latest one. */
export function workoutsText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const data = obj(r.data);
  const count = num(data.totalInWindow) ?? 0;
  const latest = list(data.recent)[0];
  const sports = list(data.perSport).map(
    (s) =>
      `${str(s.sport)} ${num(s.count) ?? 0} (${withUnit(num(s.totalDurationMin) ?? 0, "min")})`,
  );
  return sentence([
    `${label}: ${count} ${count === 1 ? "session" : "sessions"} in the last 30 days.`,
    latest &&
      `The latest: ${str(latest.sport)}, ${withUnit(num(latest.durationMin) ?? 0, "min")} on ${str(latest.date)}.`,
    sports.length > 0 && `By sport: ${sports.join(", ")}.`,
  ]);
}

/** The share of due doses taken, as the medication cards state it. */
export function adherenceText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const compliance = obj(obj(r.data).compliance);
  const rate = num(compliance.rate);
  const medications = list(compliance.scheduled).map((m) => {
    const own = num(m.rate);
    return `${fenceUserText(str(m.medication))} ${own === null ? "without a dose due yet" : `${own}%`}`;
  });
  return sentence([
    rate === null
      ? `${label}: no dose was due in the last 30 days, so there is no rate.`
      : `${label}: ${rate}% of the doses due in the last 30 days were taken.`,
    medications.length > 0 && `By medication: ${medications.join(", ")}.`,
  ]);
}

/** The cycle as the calendar has it, or the pregnancy that pauses it. */
export function cycleText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const data = obj(r.data);
  const pregnancy = obj(data.pregnancy);
  const weeks = num(pregnancy.gestationalWeeks);
  const since = num(pregnancy.postpartumWeek);
  const next = obj(data.nextEvent);
  return sentence([
    pregnancy.state === "PREGNANT" &&
      `${label}: a pregnancy is recorded${weeks !== null ? `, week ${weeks}` : ""}${
        str(pregnancy.dueDate) ? `, due ${str(pregnancy.dueDate)}` : ""
      }. The cycle forecast is paused.`,
    pregnancy.state === "POSTPARTUM" &&
      `${label}: postpartum${since !== null ? `, week ${since}` : ""}${
        str(pregnancy.deliveryDate)
          ? ` after a birth on ${str(pregnancy.deliveryDate)}`
          : ""
      }. The cycle forecast is paused.`,
    typeof data.phase === "string" &&
      `${label}: day ${num(data.dayOfCycle)}, ${data.phase.toLowerCase()} phase.`,
    str(next.nextPeriodStart) &&
      `Next period expected between ${str(next.nextPeriodStartLow)} and ${str(next.nextPeriodStartHigh)}, an estimate.`,
    str(obj(data.phaseInsight).interpretation),
  ]);
}

/** The active and the latest resolved conditions the block names. */
export function illnessText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const illness = obj(obj(r.data).illness);
  const name = (e: Json) => fenceUserText(str(e.label));
  const active = list(illness.active).map(name);
  const resolved = list(illness.recentResolved).map(name);
  return sentence([
    `${label}:`,
    active.length > 0
      ? `active now ${active.join(", ")}.`
      : "no active condition is recorded.",
    resolved.length > 0 && `Resolved lately: ${resolved.join(", ")}.`,
    "The conditions themselves are found by name through search.",
  ]);
}

/** The associations that cleared the engine's bar, in its own words. */
export function patternsText(label: string, result: unknown): string {
  const notes = list(obj(obj(result).data).drivers)
    .map((d) => str(d.note))
    .filter(Boolean)
    .slice(0, 5);
  return notes.length > 0
    ? `${label}, associations and never causes: ${notes.join(" ")}`
    : `${label}: no association between the metrics is firm enough to name.`;
}

/** The latest day's weather and air, modelled for the place. */
export function environmentText(label: string, result: unknown): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const day = list(obj(r.data).daily).at(-1);
  if (!day) return missText(label, result);
  const air = obj(day.airQuality);
  const figures: Array<[name: string, value: number | null, unit: string]> = [
    ["mean temperature", num(day.tempMean), "°C"],
    ["highest", num(day.tempMax), "°C"],
    ["PM2.5", num(air.pm25Mean), "µg/m³"],
    ["ozone", num(air.o3Max8h), "µg/m³"],
  ];
  const parts = figures.flatMap(([name, value, unit]) => {
    if (value === null) return [];
    const shown = withUnit(value, unit);
    return [`${name} ${shown}`];
  });
  return `${label}: ${parts.length > 0 ? parts.join(", ") : "a day is on file"} on ${str(day.date)}.`;
}

/** The latest reading of the markers the record holds, a handful by name. */
export function labListText(
  label: string,
  result: unknown,
  sentenceOf: (reading: CoachLabReading) => string,
): string {
  const r = obj(result);
  if (r.present !== true) return missText(label, result);
  const data = obj(r.data);
  const recent = Array.isArray(data.recent)
    ? (data.recent as CoachLabReading[])
    : [];
  const count = recent.length + (num(data.omitted) ?? 0);
  return sentence([
    `${label}: ${count} ${count === 1 ? "marker" : "markers"}, each opened by its own name (lab:<name>).`,
    ...recent.slice(0, 5).map(sentenceOf),
  ]);
}
