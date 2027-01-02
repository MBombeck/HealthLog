/**
 * v1.16.3 — schedule-era segmentation (effective dating).
 *
 * A wholesale schedule replace used to rewrite history: bands for PAST days
 * were minted from the CURRENT `medication_schedules` rows, so after a
 * times edit the whole old era read "missed at the new times". The write
 * path now archives each superseded schedule state as one
 * `MedicationScheduleRevision` row covering `[validFrom, validUntil)`; this
 * module turns those revisions into minting eras so every historical
 * surface (dose-history ledger, compliance tally, expected-slot counts,
 * write/edit attribution) reads a past day against the schedule that was
 * live THEN.
 *
 * Era rules:
 *   - revisions are chained: `validFrom` = previous revision's `validUntil`
 *     (or `medication.createdAt` for the first), `validUntil` = the replace
 *     instant. The LIVE rows cover `[newest validUntil, ∞)`. The first era
 *     also covers any range before its `validFrom`, so a pre-creation slot
 *     mints against the schedule that was live first.
 *   - boundary: a slot belongs to the era its ANCHOR lies in. Eras mint
 *     with an inclusive sub-range capped 1 ms short of `validUntil`, so an
 *     anchor exactly at the boundary mints in the NEXT era only. On-time /
 *     late tails are NOT clipped — a band minted near the end of an era
 *     keeps its full reach past the boundary.
 *   - `startsOn` stays the global floor for all eras (the engine applies
 *     it per occurrence); a times-only edit never moves it.
 *
 * Pure / synchronous like the band minter: revisions are pre-fetched by the
 * caller and threaded in — no DB access here.
 */
import {
  buildBandsForSchedules,
  type BandMinterMedication,
  type ScheduleBandGroup,
} from "@/lib/medications/scheduling/band-minter";
import {
  movedSlotsOf,
  latestSlotBefore,
  slotsMovedBehind,
  type StoredMovedSlot,
} from "@/lib/medications/scheduling/moved-slots";
import { plannedDosesOf } from "@/lib/medications/scheduling/planned-doses";
import { endedByNextPlan } from "@/lib/medications/scheduling/superseded-tail";
import {
  SCHEDULE_TYPES,
  type CanonicalSchedule,
  type Occurrence,
  type RecurrenceContext,
  type ScheduleType,
} from "@/lib/medications/scheduling/recurrence";
import { normaliseDoseWindows } from "@/lib/medications/scheduling/worker-helpers";

/** The revision projection the era splitter reads (a Prisma row drops in). */
export interface ScheduleRevisionLike {
  id: string;
  /** Inclusive start of the archived era. */
  validFrom: Date;
  /** Exclusive end of the archived era (the replace instant). */
  validUntil: Date;
  /** JSON array of {@link ScheduleRevisionEntry} snapshots. */
  payload: unknown;
  /**
   * v1.16.6 — set when a correction replaced this era (the id of the
   * superseding MANUAL revision). A superseded row is an audit record,
   * not an era: the splitter skips it. Optional so pre-existing
   * callers/tests that thread plain `{id, validFrom, validUntil,
   * payload}` projections keep compiling — absent means active.
   */
  supersededByRevisionId?: string | null;
}

/**
 * One archived schedule row inside a revision's `payload` array. The write
 * path snapshots every cadence-relevant column so the era splitter can
 * rebuild a full `CanonicalSchedule`; `label`, `dose` and
 * `unitsPerDose` ride along for the readers that name or book a dose
 * (`slot-dose.ts`) but never participate in the material-change
 * compare.
 */
export interface ScheduleRevisionEntry {
  timesOfDay: string[];
  windowStart: string;
  windowEnd: string;
  daysOfWeek: string | null;
  rrule: string | null;
  rollingIntervalDays: number | null;
  scheduleType: ScheduleType;
  cyclicOnWeeks: number | null;
  cyclicOffWeeks: number | null;
  doseWindows: unknown;
  label: string | null;
  dose: string | null;
  /** Its own units; null took the medication's, absent was not recorded. */
  unitsPerDose?: number | null;
  reminderGraceMinutes: number | null;
  /** The line the row was (`plan-line.ts`); absent before migration 0744. */
  lineId?: string;
  /** The doses the change put on another time; absent when it moved none. */
  movedSlots?: StoredMovedSlot[];
  /**
   * What a plan counted from the last dose counted from at the change, where
   * doses skipped since its last take had moved it on. Left out, the dose open
   * then was the one after that take, skipped already, and nobody was asked for
   * the one still owed.
   */
  countsFrom?: string;
}

/** One minting era: an inclusive `[from, to]` sub-range + its schedules. */
export interface ScheduleEra {
  from: Date;
  to: Date;
  schedules: CanonicalSchedule[];
  /** The last instant an archived era was in force; absent on the live one. */
  planEnd?: Date;
  /** True for the era backed by the live `medication_schedules` rows. */
  live: boolean;
  /** Slots before the era that the change put a dose on (`moved-slots.ts`). */
  movedIn: readonly Date[];
  /** The latest time such a dose had before, by its slot. */
  movedFrom: ReadonlyMap<number, Date>;
  /** By schedule, the slots whose dose has another time since the change. */
  movedAway: ReadonlyMap<string, ReadonlySet<number>>;
}

const NO_SLOTS: ReadonlySet<number> = new Set();

/**
 * The slots one plan of an era expects, from `expand` over the time it was in
 * force: with the doses a change put on it, without those it gave away.
 */
export function slotsOfEra<T extends { at: Date }>(
  era: ScheduleEra,
  schedule: Pick<CanonicalSchedule, "id">,
  expand: (range: { from: Date; to: Date }) => T[],
): T[] {
  const away = era.movedAway.get(schedule.id) ?? NO_SLOTS;
  if (away.size === 0 && era.movedIn.length === 0) return expand(era);
  const first = Math.min(...[era.from, ...era.movedIn].map(Number));
  return expand({ from: new Date(first), to: era.to }).filter(
    ({ at }) =>
      !away.has(+at) &&
      (at >= era.from || era.movedIn.some((slot) => +slot === +at)),
  );
}

/**
 * Rebuild the `CanonicalSchedule` list a revision archived. Synthetic ids
 * (`rev:<revisionId>:<idx>`) keep the engine occurrence/group plumbing
 * stable without colliding with live schedule ids. Defensive parsing: a
 * malformed payload entry degrades to an empty/cadence-less schedule the
 * band minter already treats as "no slot machinery" rather than throwing
 * on a read path.
 */
export function canonicalSchedulesFromRevision(
  revision: Pick<ScheduleRevisionLike, "id" | "payload">,
  options?: { oneShot?: boolean },
): CanonicalSchedule[] {
  if (!Array.isArray(revision.payload)) return [];
  return revision.payload.map((raw, idx) => {
    const e = (raw ?? {}) as Partial<ScheduleRevisionEntry>;
    const base: CanonicalSchedule = {
      id: `rev:${revision.id}:${idx}`,
      rrule: typeof e.rrule === "string" ? e.rrule : null,
      rollingIntervalDays:
        typeof e.rollingIntervalDays === "number"
          ? e.rollingIntervalDays
          : null,
      timesOfDay: Array.isArray(e.timesOfDay)
        ? e.timesOfDay.filter((t): t is string => typeof t === "string")
        : [],
      daysOfWeek: typeof e.daysOfWeek === "string" ? e.daysOfWeek : null,
      windowStart: typeof e.windowStart === "string" ? e.windowStart : "08:00",
      windowEnd: typeof e.windowEnd === "string" ? e.windowEnd : "08:00",
      reminderGraceMinutes:
        typeof e.reminderGraceMinutes === "number"
          ? e.reminderGraceMinutes
          : null,
      scheduleType: SCHEDULE_TYPES.includes(e.scheduleType as ScheduleType)
        ? (e.scheduleType as ScheduleType)
        : "SCHEDULED",
      cyclicOnWeeks:
        typeof e.cyclicOnWeeks === "number" ? e.cyclicOnWeeks : null,
      cyclicOffWeeks:
        typeof e.cyclicOffWeeks === "number" ? e.cyclicOffWeeks : null,
      doseWindows: normaliseDoseWindows(e.doseWindows),
      ...(typeof e.lineId === "string" && { lineId: e.lineId }),
      ...(typeof e.countsFrom === "string" && {
        countsFrom: new Date(e.countsFrom),
      }),
    };
    return withStartAsTimeOfDay(base, options?.oneShot === true);
  });
}

/**
 * A legacy row carrying only `windowStart` surfaces it as the single time of
 * day, so the minter mints its daily band. Live and archived rows alike.
 */
export function withStartAsTimeOfDay(
  schedule: CanonicalSchedule,
  oneShot: boolean,
): CanonicalSchedule {
  return schedule.timesOfDay.length === 0 &&
    schedule.rrule === null &&
    schedule.rollingIntervalDays === null &&
    schedule.scheduleType !== "PRN" &&
    !oneShot
    ? { ...schedule, timesOfDay: [schedule.windowStart] }
    : schedule;
}

/**
 * Segment an inclusive minting `range` into eras. Each revision interval
 * that intersects the range contributes one era with ITS archived
 * schedules; the remainder (from the newest `validUntil` onward) is the
 * live era. Eras are returned chronologically; an empty intersection is
 * dropped. With no revisions the result is a single live era covering the
 * whole range — the zero-revision path is byte-equivalent to not
 * segmenting at all.
 */
export function segmentRangeIntoEras(
  range: { from: Date; to: Date },
  revisions: ScheduleRevisionLike[],
  liveSchedules: CanonicalSchedule[],
  options?: { oneShot?: boolean },
): ScheduleEra[] {
  const eras: ScheduleEra[] = [];
  // Superseded rows are audit records, not eras — a correction took
  // their place. Skipping them here covers every era consumer (band
  // minting, occurrence counts) in one spot.
  const sorted = revisions
    .filter((r) => r.supersededByRevisionId == null)
    .sort((a, b) => a.validFrom.getTime() - b.validFrom.getTime());
  const movedInto = (index: number) => {
    const movedIn = slotsMovedBehind(sorted[index - 1]).filter(
      (slot) => slot >= range.from && slot <= range.to,
    );
    const changes = sorted.slice(0, index);
    return {
      movedIn,
      movedFrom: new Map(
        movedIn.map((slot) => [+slot, latestSlotBefore(changes, slot)]),
      ),
    };
  };
  for (const [index, revision] of sorted.entries()) {
    // The earliest era also covers the time before its `validFrom` (the
    // medication's creation): with no revision that stretch mints against
    // the live rows, so with revisions it mints against the schedule that
    // was live first. A dose recorded for a slot before the creation then
    // meets its slot either way (#1028); unclaimed pre-creation slots are
    // dropped by the ledger.
    const from =
      index === 0
        ? range.from
        : new Date(
            Math.max(revision.validFrom.getTime(), range.from.getTime()),
          );
    // Inclusive sub-range capped 1 ms short of `validUntil` — the anchor
    // boundary rule: a slot exactly at the boundary belongs to the era
    // that begins there, never to the one ending there.
    const planEnd = new Date(revision.validUntil.getTime() - 1);
    const to = new Date(Math.min(planEnd.getTime(), range.to.getTime()));
    const into = movedInto(index);
    if (from.getTime() > to.getTime() && into.movedIn.length === 0) continue;
    const moved = movedSlotsOf(revision.payload);
    // Left behind by a later change, when the plan in between had no dose that
    // day: taken under the second plan and moved by the third, the dose stood
    // open again on its first slot.
    const movedLater = sorted.slice(index + 1).flatMap((later) =>
      movedSlotsOf(later.payload)
        .flat()
        .filter(({ from }) => from < later.validFrom),
    );
    const schedules = canonicalSchedulesFromRevision(revision, options);
    eras.push({
      from,
      to,
      schedules,
      planEnd,
      live: false,
      ...into,
      movedAway: new Map(
        schedules.map(({ id }, i) => [
          id,
          new Set([...(moved[i] ?? []), ...movedLater].map((s) => +s.from)),
        ]),
      ),
    });
  }
  const liveFrom =
    sorted.length > 0
      ? new Date(
          Math.max(
            sorted[sorted.length - 1].validUntil.getTime(),
            range.from.getTime(),
          ),
        )
      : range.from;
  const into = movedInto(sorted.length);
  if (liveFrom.getTime() <= range.to.getTime() || into.movedIn.length > 0) {
    eras.push({
      from: liveFrom,
      to: range.to,
      schedules: liveSchedules,
      live: true,
      ...into,
      movedAway: new Map(),
    });
  }
  return eras;
}

/** Every stretch of the plan, from the first to the one in force. */
export function erasOfPlan(
  revisions: readonly ScheduleRevisionLike[],
  liveSchedules: readonly CanonicalSchedule[],
  options?: { oneShot?: boolean },
): ScheduleEra[] {
  const always = { from: new Date(0), to: new Date(8.64e15) };
  return segmentRangeIntoEras(
    always,
    [...revisions],
    [...liveSchedules],
    options,
  );
}

/**
 * What the archived plans counted from the last dose went over to.
 *
 * To fixed days: the open dose goes over to the new plan's slot of that day
 * (`open-rolling-dose.ts`), else it stays open, like one of fixed days. With no slot
 * until it was half a cycle late it vanished at the change and came back days
 * later, and a skip or a take that named it was refused or answered another
 * dose.
 *
 * To another rhythm or time: the open dose is the new plan's
 * (`anchorAtChange`), and the archived one has none (`expected-ledger.ts`).
 */
export function rollingSince(
  eras: readonly ScheduleEra[],
): Map<string, "fixed" | "rolling"> {
  return new Map(
    plannedDosesOf(eras)
      .flat()
      .flatMap(({ rolling, next, scheduleId }) =>
        rolling && next
          ? [[scheduleId, next.rolling ? "rolling" : "fixed"]]
          : [],
      ),
  );
}

/**
 * The open dose of a changed plan counts from the last take under that plan.
 * Counted from a later one, the dose taken an hour after the change had no slot
 * any more, and the take stood as an extra one beside nothing.
 */
function asOfPlanEnd(
  ctx: RecurrenceContext,
  { planEnd }: ScheduleEra,
  takes: readonly Date[] | undefined,
  { countsFrom }: CanonicalSchedule,
) {
  const last = ctx.lastIntakeAt;
  const isLater = planEnd && takes?.length && last && last > planEnd;
  const before = [
    ...(isLater ? takes.filter((at) => at <= planEnd) : last ? [last] : []),
    ...(countsFrom ? [countsFrom] : []),
  ];
  if (!isLater && !countsFrom) return ctx;
  return {
    ...ctx,
    lastIntakeAt:
      before.length > 0 ? new Date(Math.max(...before.map(Number))) : null,
  };
}

/** {@link slotsOfEra} over the group a plan's bands come in. */
function bandsOfEra(
  era: ScheduleEra,
  schedule: CanonicalSchedule,
  mint: (range: { from: Date; to: Date }) => ScheduleBandGroup[],
): ScheduleBandGroup[] {
  let groups: ScheduleBandGroup[] = [];
  const own = new Set(
    slotsOfEra(era, schedule, (range) => {
      groups = mint(range);
      return groups.flatMap((group) => group.bands);
    }),
  );
  return groups.map((group) => ({
    ...group,
    bands: group.bands
      .filter((band) => own.has(band))
      .map((band, i, bands) => {
        const before = era.movedFrom.get(+band.at) ?? band.at;
        if (before <= band.at) return band;
        // As long as before, up to the window of the next dose.
        const until = Math.min(
          +band.overdueEnd + (+before - +band.at),
          +(bands[i + 1]?.onTimeStart ?? Infinity),
        );
        return until > +band.overdueEnd
          ? { ...band, overdueEnd: new Date(until) }
          : band;
      }),
  }));
}

/**
 * Era-aware drop-in for `buildBandsForSchedules`: segments the range into
 * eras and mints each era with the schedules that were live THEN,
 * concatenating the per-schedule groups. Archived-era groups carry the
 * synthetic `rev:<id>:<idx>` schedule ids. With no revisions this is a
 * plain pass-through to `buildBandsForSchedules` — every existing caller
 * keeps its exact behaviour until it threads revisions in.
 */
export function buildBandsForSchedulesWithEras(input: {
  medication: BandMinterMedication;
  schedules: CanonicalSchedule[];
  revisions: ScheduleRevisionLike[];
  ctx: RecurrenceContext;
  userTz: string;
  range: { from: Date; to: Date };
  now: Date;
  intakeInstants?: Date[];
  /** The open rolling dose too; it belongs to the plan in force now. */
  includeOpenRollingOccurrence?: boolean;
}): ScheduleBandGroup[] {
  if (input.revisions.length === 0) {
    return buildBandsForSchedules(input);
  }
  const eras = segmentRangeIntoEras(
    input.range,
    input.revisions,
    input.schedules,
    {
      oneShot: input.medication.oneShot,
    },
  );
  const history = erasOfPlan(input.revisions, input.schedules, {
    oneShot: input.medication.oneShot,
  });
  const since = rollingSince(history);
  const doses = plannedDosesOf(history);
  const slotsIn = (
    index: number,
    scheduleId: string,
    range: { from: Date; to: Date },
  ) => {
    const { schedules, movedAway } = history[index]!;
    return buildBandsForSchedules({
      ...input,
      schedules: schedules.filter(({ id }) => id === scheduleId),
      range,
    })
      .flatMap((group) => group.bands)
      .filter(({ at }) => !movedAway.get(scheduleId)?.has(+at));
  };
  const ended = (era: ScheduleEra, groups: ScheduleBandGroup[], id: string) =>
    groups.map((group) => ({
      ...group,
      bands: endedByNextPlan(group.bands, {
        planEnd: era.planEnd,
        userTz: input.userTz,
        scheduleId: id,
        eras: history,
        doses,
        slotsIn,
      }),
    }));
  const bandsOf = (era: ScheduleEra) =>
    era.schedules.flatMap((schedule) => {
      // The plan's doses that have another time since.
      const away = era.movedAway.get(schedule.id) ?? NO_SLOTS;
      const mint = (range: { from: Date; to: Date }) =>
        buildBandsForSchedules({
          medication: input.medication,
          schedules: [schedule],
          ctx: asOfPlanEnd(input.ctx, era, input.intakeInstants, schedule),
          userTz: input.userTz,
          range,
          now: input.now,
          intakeInstants: input.intakeInstants,
          includeOpenRollingOccurrence: era.live
            ? input.includeOpenRollingOccurrence
            : since.get(schedule.id) === "fixed" && away.size === 0,
          planEnd: era.planEnd,
        });
      if (!schedule.rollingIntervalDays) {
        return ended(era, bandsOfEra(era, schedule, mint), schedule.id);
      }
      const groups = mint(era).map((group) => ({
        ...group,
        bands: group.bands
          .filter((band) => !away.has(+band.at))
          // A take entered later counts the open dose anew, and it is the new
          // plan's already: no second one stays open behind the change.
          .map((band) =>
            away.size > 0 && era.planEnd && band.overdueEnd > era.planEnd
              ? { ...band, overdueEnd: era.planEnd }
              : band,
          ),
      }));
      return ended(era, groups, schedule.id);
    });
  const groups = eras.flatMap(bandsOf);
  if (!input.includeOpenRollingOccurrence) return groups;
  // Due before the plan was changed, the open dose of a plan counted from the
  // last one is asked for by the plan in force now, and lies before its era.
  const isKnown = ({ at }: { at: Date }) =>
    groups.some(({ bands }) => bands.some((band) => +band.at === +at));
  const open = buildBandsForSchedules({
    ...input,
    schedules: input.schedules.filter((s) => s.rollingIntervalDays !== null),
    intakeInstants: [],
  }).map((group) => ({
    ...group,
    bands: group.bands.filter((band) => !isKnown(band)),
  }));
  return [...groups, ...open.filter(({ bands }) => bands.length > 0)];
}

/**
 * Era-aware occurrence expansion for the auto-take pass, which writes slots
 * instead of judging them: expands each era's schedules over the era's
 * sub-range via the supplied expander and returns the chronological union.
 */
export function occurrencesAcrossEras(
  range: { from: Date; to: Date },
  revisions: ScheduleRevisionLike[],
  liveSchedules: CanonicalSchedule[],
  expand: (schedule: CanonicalSchedule, from: Date, to: Date) => Occurrence[],
  options?: { oneShot?: boolean },
): Occurrence[] {
  const eras = segmentRangeIntoEras(range, revisions, liveSchedules, options);
  const all: Occurrence[] = [];
  for (const era of eras) {
    for (const schedule of era.schedules) {
      all.push(
        ...slotsOfEra(era, schedule, ({ from, to }) =>
          expand(schedule, from, to),
        ),
      );
    }
  }
  return all.sort((a, b) => a.at.getTime() - b.at.getTime());
}

// ────────────────────────────────────────────────────────────────────
// Write-path helpers: snapshot + material-change compare
// ────────────────────────────────────────────────────────────────────

/** The schedule-row projection the snapshot reads (a Prisma row drops in). */
export interface ScheduleSnapshotRow {
  timesOfDay: string[];
  windowStart: string;
  windowEnd: string;
  daysOfWeek: string | null;
  rrule: string | null;
  rollingIntervalDays: number | null;
  scheduleType: ScheduleType;
  cyclicOnWeeks: number | null;
  cyclicOffWeeks: number | null;
  doseWindows: unknown;
  label: string | null;
  dose: string | null;
  /** Left out when nobody said how many units a dose took. */
  unitsPerDose?: { toString(): string } | number | null;
  reminderGraceMinutes: number | null;
  lineId?: string;
}

/** Snapshot one schedule row into a revision payload entry. */
export function toRevisionPayloadEntry(
  row: ScheduleSnapshotRow,
): ScheduleRevisionEntry {
  return {
    timesOfDay: [...row.timesOfDay],
    windowStart: row.windowStart,
    windowEnd: row.windowEnd,
    daysOfWeek: row.daysOfWeek,
    rrule: row.rrule,
    rollingIntervalDays: row.rollingIntervalDays,
    scheduleType: row.scheduleType,
    cyclicOnWeeks: row.cyclicOnWeeks,
    cyclicOffWeeks: row.cyclicOffWeeks,
    doseWindows: row.doseWindows ?? null,
    label: row.label,
    dose: row.dose,
    ...(row.unitsPerDose !== undefined && {
      unitsPerDose: row.unitsPerDose === null ? null : Number(row.unitsPerDose),
    }),
    reminderGraceMinutes: row.reminderGraceMinutes,
    ...(row.lineId !== undefined && { lineId: row.lineId }),
  };
}

/**
 * Normalised cadence fingerprint of one snapshot entry. Sorted
 * `timesOfDay`, normalised `doseWindows` sorted by `timeOfDay`, and only
 * the fields that change WHICH slots/bands history mints — `label` and
 * `dose` are display-only and excluded, so renaming a schedule never
 * archives a phantom revision.
 */
function cadenceFingerprint(entry: ScheduleRevisionEntry): string {
  const windows = (normaliseDoseWindows(entry.doseWindows) ?? [])
    .map((w) => `${w.timeOfDay}>${w.start}-${w.end}`)
    .sort();
  return JSON.stringify({
    timesOfDay: [...entry.timesOfDay].sort(),
    windowStart: entry.windowStart,
    windowEnd: entry.windowEnd,
    daysOfWeek: entry.daysOfWeek,
    rrule: entry.rrule,
    rollingIntervalDays: entry.rollingIntervalDays,
    scheduleType: entry.scheduleType,
    cyclicOnWeeks: entry.cyclicOnWeeks,
    cyclicOffWeeks: entry.cyclicOffWeeks,
    doseWindows: windows,
    reminderGraceMinutes: entry.reminderGraceMinutes,
  });
}

/**
 * True when the two schedule sets differ in any cadence-relevant field —
 * the gate for archiving a revision on a wholesale replace. Order- and
 * label-insensitive: a no-op edit (the editor echoing the same rows back,
 * possibly reordered or relabelled) must NOT mint a revision.
 */
export function schedulesMateriallyDiffer(
  before: ScheduleRevisionEntry[],
  after: ScheduleRevisionEntry[],
): boolean {
  if (before.length !== after.length) return true;
  const a = before.map(cadenceFingerprint).sort();
  const b = after.map(cadenceFingerprint).sort();
  return a.some((fp, i) => fp !== b[i]);
}

/**
 * Whether a schedule replace changes what is due: a tracking transition, an
 * untracked stretch, or a cadence that materially differs. The one predicate
 * for both consequences of a replace, the archived era and the tombstoned
 * open slots of today and later. A save that repeats the schedule changes
 * neither, so today's open rows keep their ids and nothing is re-minted.
 */
export function scheduleReplaceChangesCadence(input: {
  before: ScheduleRevisionEntry[];
  after: ScheduleRevisionEntry[];
  wasTracked: boolean;
  trackingChanged: boolean;
}): boolean {
  return (
    input.trackingChanged ||
    !input.wasTracked ||
    schedulesMateriallyDiffer(input.before, input.after)
  );
}
