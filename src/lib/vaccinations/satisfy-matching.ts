/**
 * Logging a dose clears the booster reminders it answers.
 *
 * This is the reader half of `MeasurementReminder.vaccinationAntigen`, and the
 * whole of it. The writer — the booster mint, which is rung 2: prefilled,
 * user-confirmed, editable, declinable — lands with the capture surface. The
 * column is a match key and nothing else: no cron query changes, no reminder
 * DTO field, no new queue, no new notification event type, no new preference,
 * and the published `origin` enum still reads `["VORSORGE","COACH"]`. A
 * booster reminder is an ordinary preventive-care row that happens to say
 * which antigen would settle it.
 *
 * ── Why components, not the slug ───────────────────────────────────────────
 *
 * A reminder is keyed by an ANTIGEN. A dose is recorded as whatever
 * preparation the person was given, which is usually a combination. Matching
 * the record's own slug against the reminder's key would mean a Tdap dose left
 * a tetanus booster standing, which is the named failure mode of this whole
 * design. So the dose is expanded to its component antigens first, and every
 * reminder any of them matches is satisfied.
 *
 * A free-text-only dose matches nothing. Nothing here reads `vaccineName`: a
 * name string is not evidence about which antigens were in the syringe, and a
 * booster cleared by a guess is worse than a booster not cleared at all. A
 * dose logged against the person's own vaccine definition (v1.42, #1005)
 * counts its listed antigens, the same way a catalogue combination does.
 *
 * ── The latest dose, never the one just written ───────────────────────────
 *
 * A booster is due one interval after the LATEST live dose of its antigen,
 * however the doses were entered and whatever gaps lie between them: once the
 * base series is done, a skipped yearly refresher changes nothing. So the
 * reminder is satisfied at the newest dose of each antigen in the person's
 * history, not at the date of the dose that triggered the run. Satisfying at
 * the triggering dose let a transcribed Pass page from three years ago anchor
 * a reminder that a dose from last month had already planned (#2072).
 *
 * ── Cold path only ─────────────────────────────────────────────────────────
 *
 * It runs inside the transaction of the writes that change a person's dose
 * history — create, edit, delete, restore — and of the booster mint. Never on
 * a cron, never on an ingest hook: the never-nag query in
 * `src/lib/jobs/measurement-reminder.ts` is untouched by this feature.
 *
 * ── Forward through `satisfyReminder`, back only over what a dose wrote ────
 *
 *   - **Forward.** A newer latest dose satisfies through the engine's one
 *     primitive, which re-anchors `nextDueAt` on the dose: logging a tetanus
 *     dose from 2019 against a ten-year reminder moves the due date to 2029,
 *     and one old enough that the recomputed date is already past leaves the
 *     reminder due. An old dose does not silence a real gap.
 *   - **Back.** When the latest dose is now older than `lastSatisfiedAt` (its
 *     date was corrected back, or it was deleted), the reminder follows it
 *     back, but only when `lastSatisfiedAt` was written by a dose: the ledger
 *     holds a `vaccination` event at exactly that instant. The dose-written
 *     events past the new anchor go with it, because the doses they recorded
 *     no longer exist on those days. A booster marked done by hand, or one
 *     satisfied before the ledger existed, keeps its date: transcribing a 1987
 *     Pass page never clears or re-opens a booster somebody settled
 *     themselves, which keeps bulk back-entry safe. A skip still holds the
 *     due date where the skip put it.
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";

import {
  SATISFIABLE_REMINDER_SELECT,
  satisfyReminder,
  type SatisfiableReminder,
} from "@/lib/measurement-reminders/satisfy";
import { computeReminderNextDueAt } from "@/lib/measurement-reminders/scheduling";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { startOfLocalDayKey } from "@/lib/tz/local-day";
import {
  componentsForDose,
  loadCustomVaccineLookup,
  type VaccineIdentity,
} from "@/lib/vaccinations/resolve-vaccine-entry";
import { VACCINE_CATALOG } from "@/lib/vaccinations/vaccine-catalog";

/** What the create route needs back: which reminders moved, and the first. */
export interface BoosterSatisfyResult {
  /**
   * Ids of every reminder this dose advanced, in catalogue component order.
   * A reminder advanced by a newer dose in the history is not listed: this
   * dose did not settle it.
   */
  satisfiedReminderIds: string[];
  /**
   * The id stamped onto `VaccinationRecord.reminderId`.
   *
   * The first satisfied reminder in catalogue component order, so a Tdap dose
   * that clears a tetanus and a pertussis booster always records the same one
   * rather than whichever the database returned first. The column records ONE
   * act; the engine records them all, in each row's own `lastSatisfiedAt`.
   */
  primaryReminderId: string | null;
}

/** One reminder a settle advanced, and the dose that settled it. */
export interface SettledBooster {
  reminderId: string;
  /** The live dose the reminder now counts from. */
  doseId: string;
}

/**
 * The newest live dose of each antigen, by record id and date. Ties on one
 * day break on the larger id, the reverse of the series walk's order, so the
 * dose the series numbers last is the one the booster counts from. Reads only
 * the doses whose catalogue entry or own definition can contain one of the
 * antigens.
 */
async function latestDoseByAntigen(
  tx: Prisma.TransactionClient,
  userId: string,
  antigens: ReadonlySet<string>,
): Promise<Map<string, { id: string; occurredAt: Date }>> {
  const customs = await loadCustomVaccineLookup(tx, userId);
  const contains = (components: readonly string[]) =>
    components.some((component) => antigens.has(component));
  const catalogSlugs = VACCINE_CATALOG.filter((entry) =>
    contains(entry.components),
  ).map((entry) => entry.slug);
  const customIds = [...customs.values()]
    .filter((custom) => contains(custom.components))
    .map((custom) => custom.id);

  const records = await tx.vaccinationRecord.findMany({
    where: {
      userId,
      deletedAt: null,
      OR: [
        { antigenSlug: { in: catalogSlugs } },
        { customVaccineId: { in: customIds } },
      ],
    },
    select: {
      id: true,
      occurredAt: true,
      antigenSlug: true,
      customVaccineId: true,
    },
    orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
  });

  const latest = new Map<string, { id: string; occurredAt: Date }>();
  for (const record of records) {
    for (const antigen of componentsForDose(record, customs)) {
      if (antigens.has(antigen) && !latest.has(antigen)) {
        latest.set(antigen, { id: record.id, occurredAt: record.occurredAt });
      }
    }
    if (latest.size === antigens.size) break;
  }
  return latest;
}

/**
 * Pull a reminder back to `doseAt`, the start of the day of its newest live
 * dose (null when none is left). A no-op unless a dose wrote the current
 * `lastSatisfiedAt`; see the file comment. Returns whether it moved.
 */
async function rewindToLatestDose(
  tx: Prisma.TransactionClient,
  reminder: SatisfiableReminder,
  doseAt: Date | null,
  timezone: string,
): Promise<boolean> {
  const current = reminder.lastSatisfiedAt;
  if (current === null) return false;
  const writtenByDose = await tx.measurementReminderEvent.findFirst({
    where: {
      reminderId: reminder.id,
      kind: "SATISFIED",
      source: "vaccination",
      occurredAt: current,
    },
    select: { id: true },
  });
  if (!writtenByDose) return false;

  // Anything else that settled the reminder (done by hand, a visit) is a
  // floor the rewind never passes.
  const otherwise = await tx.measurementReminderEvent.findFirst({
    where: {
      reminderId: reminder.id,
      kind: "SATISFIED",
      source: { not: "vaccination" },
    },
    orderBy: { occurredAt: "desc" },
    select: { occurredAt: true },
  });
  const floor = otherwise?.occurredAt ?? null;
  const target =
    doseAt && (!floor || doseAt.getTime() > floor.getTime()) ? doseAt : floor;
  if (target && target.getTime() >= current.getTime()) return false;

  const anchorAt =
    reminder.lastSkippedAt &&
    (!target || reminder.lastSkippedAt.getTime() > target.getTime())
      ? reminder.lastSkippedAt
      : target;
  const nextDueAt = computeReminderNextDueAt(
    {
      intervalDays: reminder.intervalDays,
      rrule: reminder.rrule,
      anchorDate: reminder.anchorDate,
      notifyHour: reminder.notifyHour,
      lastSatisfiedAt: anchorAt,
      createdAt: reminder.createdAt,
      endsOn: reminder.endsOn,
    },
    timezone,
    anchorAt ?? reminder.createdAt,
  );

  const moved = await tx.measurementReminder.updateMany({
    where: { id: reminder.id, lastSatisfiedAt: current },
    data: { lastSatisfiedAt: target, nextDueAt, snoozedUntil: null },
  });
  if (moved.count === 0) return false;

  await tx.measurementReminderEvent.deleteMany({
    where: {
      reminderId: reminder.id,
      kind: "SATISFIED",
      source: "vaccination",
      ...(target ? { occurredAt: { gt: target } } : {}),
    },
  });
  // The anchor is a dose again, so the ledger says so: the next correction
  // can only rewind over what a dose wrote.
  if (target && doseAt && target.getTime() === doseAt.getTime()) {
    const held = await tx.measurementReminderEvent.findFirst({
      where: {
        reminderId: reminder.id,
        kind: "SATISFIED",
        source: "vaccination",
        occurredAt: target,
      },
      select: { id: true },
    });
    if (!held) {
      await tx.measurementReminderEvent.create({
        data: {
          userId: reminder.userId,
          reminderId: reminder.id,
          kind: "SATISFIED",
          occurredAt: target,
          onTime: true,
          source: "vaccination",
        },
      });
    }
  }
  return true;
}

/**
 * Make every live booster reminder keyed on one of `antigens` count from the
 * newest live dose of its antigen. The one rule every dose-history write runs.
 *
 * `reschedule` is for the booster mint, which has just changed the cadence:
 * a reminder already anchored on its latest dose gets its due date computed
 * again at the new interval instead of being left as it was.
 *
 * Takes the transaction client the write runs in, so the reminder change and
 * the record change commit or roll back together: a dose that failed to save
 * must not leave a booster looking settled.
 */
export async function settleBoostersOnLatestDose(
  tx: Prisma.TransactionClient,
  userId: string,
  antigens: readonly string[],
  timezone: string,
  options: { reschedule?: boolean } = {},
): Promise<SettledBooster[]> {
  if (antigens.length === 0) return [];

  const reminders = await tx.measurementReminder.findMany({
    where: {
      userId,
      deletedAt: null,
      // An ordinary Vorsorge reminder carries NULL here and is never touched:
      // the `in` filter cannot match a null, so the fence is structural rather
      // than a condition somebody has to remember.
      vaccinationAntigen: { in: [...antigens] },
    },
    select: { ...SATISFIABLE_REMINDER_SELECT, vaccinationAntigen: true },
  });
  if (reminders.length === 0) return [];

  // Deterministic: component order, then id, so two reminders for the same
  // antigen still resolve to a stable primary.
  const rank = new Map(antigens.map((antigen, index) => [antigen, index]));
  const ordered = [...reminders].sort((a, b) => {
    const byAntigen =
      (rank.get(a.vaccinationAntigen ?? "") ?? Number.MAX_SAFE_INTEGER) -
      (rank.get(b.vaccinationAntigen ?? "") ?? Number.MAX_SAFE_INTEGER);
    return byAntigen !== 0 ? byAntigen : a.id.localeCompare(b.id);
  });

  const latest = await latestDoseByAntigen(tx, userId, new Set(antigens));

  const settled: SettledBooster[] = [];
  for (const { vaccinationAntigen, ...reminder } of ordered) {
    const dose = latest.get(vaccinationAntigen ?? "");
    // The dose date is a calendar date at UTC midnight, the evening before
    // west of UTC; the reminder engine reads an instant in the person's zone,
    // so it gets the start of that day there, as the booster mint does.
    const doseAt = dose
      ? startOfLocalDayKey(dateOnlyKey(dose.occurredAt), timezone)
      : null;
    const current = reminder.lastSatisfiedAt;

    let moved = false;
    if (doseAt && (!current || doseAt.getTime() > current.getTime())) {
      // `satisfyReminder` types its client as the full `PrismaClient` because
      // every other caller hands it one; the only members it touches are
      // `measurementReminder.updateMany` and `measurementReminderEvent.create`,
      // which a transaction client has. The cast is confined to this line so
      // the advance stays inside the caller's transaction.
      moved = (
        await satisfyReminder(
          tx as unknown as PrismaClient,
          reminder,
          timezone,
          doseAt,
          "vaccination",
        )
      ).satisfied;
    } else if (current && (!doseAt || doseAt.getTime() < current.getTime())) {
      moved = await rewindToLatestDose(tx, reminder, doseAt, timezone);
    }
    if (moved && dose) {
      settled.push({ reminderId: reminder.id, doseId: dose.id });
    }

    if (!moved && options.reschedule) {
      const anchorAt =
        reminder.lastSkippedAt &&
        (!current || reminder.lastSkippedAt.getTime() > current.getTime())
          ? reminder.lastSkippedAt
          : current;
      await tx.measurementReminder.update({
        where: { id: reminder.id },
        data: {
          nextDueAt: computeReminderNextDueAt(
            { ...reminder, lastSatisfiedAt: anchorAt },
            timezone,
            anchorAt ?? reminder.createdAt,
          ),
          snoozedUntil: null,
        },
      });
    }
  }
  return settled;
}

/**
 * Satisfy every live booster reminder a freshly logged dose answers, at the
 * newest dose of each of its antigens. Reports only the reminders this dose
 * itself settled, which is what its `reminderId` records.
 */
export async function satisfyBoostersForDose(
  tx: Prisma.TransactionClient,
  userId: string,
  dose: VaccineIdentity & { id: string },
  timezone: string,
): Promise<BoosterSatisfyResult> {
  const components = componentsForDose(
    dose,
    dose.customVaccineId
      ? await loadCustomVaccineLookup(tx, userId)
      : undefined,
  );
  const satisfiedReminderIds = (
    await settleBoostersOnLatestDose(tx, userId, components, timezone)
  )
    .filter((settled) => settled.doseId === dose.id)
    .map((settled) => settled.reminderId);
  return {
    satisfiedReminderIds,
    primaryReminderId: satisfiedReminderIds[0] ?? null,
  };
}

/**
 * Run the rule for every antigen the given dose identities contain — an edit
 * passes the row before and after, so a dose moved to another vaccine settles
 * both, and a delete passes the row it removed. Unchanged identities and dates
 * settle nothing.
 */
export async function settleBoostersForDoses(
  tx: Prisma.TransactionClient,
  userId: string,
  doses: readonly VaccineIdentity[],
  timezone: string,
): Promise<SettledBooster[]> {
  const customs = doses.some((dose) => dose.customVaccineId)
    ? await loadCustomVaccineLookup(tx, userId)
    : undefined;
  const antigens = new Set(
    doses.flatMap((dose) => componentsForDose(dose, customs)),
  );
  return settleBoostersOnLatestDose(tx, userId, [...antigens], timezone);
}
