/** Plays one journey and collects every broken rule on the way. */
import { vi } from "vitest";

import { DOSE_LEDGER_MEDICATION_INCLUDE } from "@/lib/medications/dose-state/ledger";
import { loadDoseLedger } from "@/lib/medications/dose-state/ledger";

import { getPrismaClient } from "../../integration/setup";
import type { Journey } from "./journey";
import {
  checkEnd,
  checkReports,
  checkStep,
  checkSurfaces,
  checkToday,
  type Broken,
} from "./rules";
import {
  begin,
  end,
  getUserTodayBounds,
  liveRows,
  lockEnds,
  run,
  surfaces,
  today,
  type Surfaces,
  type World,
} from "./world";

const MIN = 60_000;
/** How long after a step the surfaces are asked again. */
const LATER = [2, 65, 7 * 60, 26 * 60, 5 * 1440, 7 * 1440 + 90];

export interface Found extends Broken {
  /** The step after which it was seen, and how many minutes later. */
  step: number;
  after: number;
}

async function historyToEndOfDay(world: World): Promise<Surfaces["history"]> {
  const now = new Date();
  const medication = await getPrismaClient().medication.findUniqueOrThrow({
    where: { id: world.medId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  const { start, end: to } = getUserTodayBounds(now, world.tz);
  const { rows } = await loadDoseLedger({
    medication,
    userId: world.userId,
    userTz: world.tz,
    from: new Date(+start - 10 * 1440 * MIN),
    to,
    now,
  });
  return rows.map((row) => ({
    kind: row.kind,
    at: row.at.toISOString(),
    status: row.status,
    state: null,
    intakeId: row.intake?.id ?? null,
    takenAt: row.intake?.takenAt?.toISOString() ?? null,
    scheduleId: row.band?.scheduleId ?? null,
    missedAfter: null,
  }));
}

export async function play(
  journey: Journey,
  options: {
    until?: (found: Found[]) => boolean;
    /** Every answer of every surface, to compare two versions of the code. */
    trace?: (seen: unknown) => void;
  } = {},
): Promise<Found[]> {
  const found: Found[] = [];
  const world = await begin(journey);
  try {
    let before = await surfaces(world);
    let locked: string[] = [];
    for (const [step, what] of journey.steps.entries()) {
      const add = (after: number, broken: Broken[]) => {
        for (const b of broken) found.push({ ...b, step, after });
      };
      const sentBefore = world.sent.length;
      // The state just before a reminder tick, to judge what it sends.
      const result = await run(world, what);
      const now = new Date();
      const seen = await surfaces(world);
      if (what.do === "tick") {
        for (const { slot } of world.sent.slice(sentBefore)) {
          const at = slot.toISOString();
          const answered = seen.history.some(
            (r) =>
              r.at === at && (r.takenAt !== null || r.status === "skipped"),
          );
          const known =
            seen.open.includes(at) ||
            seen.next?.at === at ||
            seen.history.some((r) => r.at === at);
          if (answered || !known) {
            add(0, [
              {
                rule: "reminder-wrong",
                says: `reminded of ${at}, ${answered ? "answered" : "on no surface"}`,
              },
            ]);
          }
        }
      }
      add(0, await checkStep(world, result, before, seen));
      add(0, await checkSurfaces(world, seen));
      options.trace?.(seen);
      const day = await today(world);
      const again = await surfaces(world);
      options.trace?.([day, await liveRows(world)]);
      if (result.recorded) {
        for (const at of locked) {
          if (again.open.includes(at) || (await lockEnds(world, at))) continue;
          const says = `the lock screen keeps the dose of ${at} after it was answered`;
          add(0, [{ rule: "lock-stays", says }]);
        }
      }
      locked = day.lock;
      add(
        0,
        checkToday(world, seen, again, day, await historyToEndOfDay(world)),
      );
      if (!["wait", "until", "tick"].includes(what.do)) {
        // Two of the later looks, another pair after each step.
        for (const after of [0, 3].map((n) => LATER[(step + n) % 6]!)) {
          vi.setSystemTime(new Date(+now + after * MIN));
          const later = await surfaces(world);
          options.trace?.(later);
          add(after, await checkSurfaces(world, later));
        }
        vi.setSystemTime(now);
      }
      if (step === journey.steps.length - 1) {
        add(0, await checkReports(world, again));
        add(0, checkEnd(world, again));
      }
      if (options.until?.(found)) return found;
      before = again;
    }
    return found;
  } finally {
    await end(world);
  }
}

/** Plays a journey and tells it step by step, for a report. */
export async function tell(journey: Journey): Promise<string[]> {
  const world = await begin(journey);
  const out: string[] = [];
  const clock = (at: string | Date | null) =>
    at === null
      ? "-"
      : new Date(at)
          .toLocaleString("sv-SE", { timeZone: world.tz })
          .slice(5, 16);
  try {
    for (const step of journey.steps) {
      const result = await run(world, step);
      const day = await today(world);
      const s = await surfaces(world);
      out.push(
        `${JSON.stringify(step)}${result.refused ? " REFUSED" : ""}`,
        `   ${clock(new Date())} next ${clock(s.next?.at ?? null)} ${s.next?.state ?? ""} | card ${clock(s.card?.at ?? null)} ${s.card?.state ?? ""} | open ${s.open.map(clock)} | reminder ${s.asked.map(clock)} | lock ${day.lock.map(clock)} | dashboard ${day.taken}/${day.scheduled}, skipped ${day.skipped} | rate ${JSON.stringify(s.adherence)}`,
        `   history ${s.history.map((r) => `${r.kind}@${clock(r.at)}=${r.status}${r.takenAt ? `(${clock(r.takenAt)})` : ""}`).join(" ")}`,
        `   today ${day.rows.map((r) => `${clock(r.at)}=${r.status}/${r.state}`).join(" ")}`,
        `   rows ${(await liveRows(world)).map((r) => `[for ${clock(r.scheduledFor)} taken ${clock(r.takenAt)}${r.skipped ? " skipped" : ""}${r.autoMissed ? " autoMissed" : ""} ${r.source} ${r.attributionSource}]`).join(" ")}`,
      );
    }
  } finally {
    await end(world);
  }
  return out;
}
