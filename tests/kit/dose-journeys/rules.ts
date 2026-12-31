/**
 * What has to hold for a dose, whatever was done before. Written from what a
 * person taking a medicine expects, not from the code:
 *
 *  1. asked-again      A dose just recorded is not asked for again, by no
 *                      surface. Asking again is how a double dose happens.
 *  2. rolling-next     On a plan counted from the last dose, the next one is
 *                      due one interval after the last take, on the clock
 *                      time of the plan, and not before.
 *  3. dose-lost        A dose nobody answered stays: open while it can be
 *                      taken, missed after that. A take or a skip changes one
 *                      dose, never the answer of another.
 *  4. made-up-dose     No dose appears that the plan does not hold.
 *  5. one-to-one       A take answers at most one dose, a dose holds at most
 *                      one take, and every take is in the history once.
 *  6. skip-overdue     A skipped dose is not due or overdue afterwards.
 *  7. disagree         Card, list, dashboard, today list, history, reminder
 *                      worker, assistant tool and adherence say the same
 *                      about a dose at the same instant.
 *  8. undo             Undoing a record gives back exactly what was shown
 *                      before it.
 *  9. reminder-wrong   No reminder for an answered dose.
 * 10. reminder-absent  A dose that stays open is reminded of.
 * 11. stock            The stock falls by one dose per take, once.
 * 12. reading-changes  Looking at the app changes nothing it says.
 * 13. adherence        The rate counts what the history shows.
 * 14. take-lost        A take the app accepted is stored at its time.
 * 15. today-misses     An open dose of today is on the today list, with its
 *                      state.
 * 16. made-up-miss     No dose reads missed that was answered.
 * 17. report           Doctor report, FHIR bundle and Coach count what the
 *                      history counts.
 */
import { getUserTodayBounds, localHmAsUtc } from "@/lib/tz/local-day";

import { getPrismaClient } from "../../integration/setup";
import type { Plan } from "./journey";
import {
  liveRows,
  STOCK,
  type StepResult,
  type Surfaces,
  type Today,
  type World,
  reports,
} from "./world";

const MIN = 60_000;
const DAY = 1440 * MIN;

export interface Broken {
  rule: string;
  says: string;
}

const inBerlin = (at: string | Date | null) =>
  at === null
    ? "none"
    : new Date(at).toLocaleString("sv-SE", { timeZone: "Europe/Berlin" });

/** The clock time of a plan on the local day `days` after an instant. */
function clockAfter(at: Date, days: number, time: string, tz: string): Date {
  const [hour, minute] = time.split(":").map(Number);
  const noon = localHmAsUtc(at, tz, 12, 0);
  return localHmAsUtc(new Date(+noon + days * DAY), tz, hour!, minute!);
}

/** Every dose a calendar plan holds from its start day to `to`. */
function calendarDoses(plan: Plan, start: Date, to: Date, tz: string): Date[] {
  if (plan.kind === "pair") {
    return plan.plans.flatMap((p) => calendarDoses(p, start, to, tz));
  }
  if (plan.kind === "asNeeded" || plan.kind === "rolling") return [];
  const out: Date[] = [];
  const times = plan.kind === "daily" ? plan.times : [plan.time];
  for (let day = 0; ; day++) {
    const noon = clockAfter(start, day, "12:00", tz);
    if (+noon > +to + DAY) return out;
    if (plan.kind === "oneShot" && day > 0) return out;
    if (plan.kind === "weekdays") {
      const name = noon.toLocaleDateString("en", {
        timeZone: tz,
        weekday: "short",
      });
      const at = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
      if (!plan.days.includes(at.indexOf(name))) continue;
    }
    if (plan.kind === "cyclic") {
      const week = Math.floor(day / 7) % (plan.on + plan.off);
      if (week >= plan.on) continue;
    }
    for (const time of times) {
      const at = clockAfter(start, day, time, tz);
      if (+at <= +to) out.push(at);
    }
  }
}

const holdsRolling = (plan: Plan): boolean =>
  plan.kind === "rolling" ||
  (plan.kind === "pair" && plan.plans.some(holdsRolling));

/** Rules one look at all surfaces can answer. */
export async function checkSurfaces(
  world: World,
  seen: Surfaces,
): Promise<Broken[]> {
  const broken: Broken[] = [];
  const say = (rule: string, says: string) => broken.push({ rule, says });
  const { now, history, next } = seen;
  const rows = await liveRows(world);
  const takes = rows.filter(
    (r) => r.takenAt !== null && !r.skipped && +r.takenAt <= +now,
  );
  const slots = history.filter((r) => r.kind === "slot");

  // 5: one take, one dose.
  for (const take of takes) {
    const shown = history.filter((r) => r.intakeId === take.id);
    if (shown.length !== 1) {
      say(
        "one-to-one",
        `the take of ${inBerlin(take.takenAt)} is in the history ${shown.length} times`,
      );
    }
  }
  const seats = slots.map((r) => `${r.at}|${r.scheduleId}`);
  const twice = seats.find(
    (seat, i) =>
      seats.indexOf(seat) !== i &&
      slots.some((r) => `${r.at}|${r.scheduleId}` === seat && !r.takenAt),
  );
  if (twice) {
    say(
      "one-to-one",
      `two history rows for the dose of ${inBerlin(twice.split("|")[0]!)}`,
    );
  }

  // 1: whatever is open now is not a dose recorded at that very time.
  const card =
    seen.card && ["due", "overdue"].includes(seen.card.state)
      ? seen.card.at
      : null;
  const asking = new Set([
    ...seen.open,
    ...seen.asked,
    ...(next && next.state !== "pending" ? [next.at] : []),
  ]);
  for (const at of new Set([...asking, ...(card ? [card] : [])])) {
    const take = takes.find(
      (t) =>
        Math.abs(+t.takenAt! - Date.parse(at)) < MIN &&
        (+t.scheduledFor === +t.takenAt! ||
          Math.abs(+t.scheduledFor - Date.parse(at)) < MIN),
    );
    if (take) {
      say(
        asking.has(at) ? "asked-again" : "asked-again-card",
        `the dose of ${inBerlin(at)} is asked for, taken at ${inBerlin(take.takenAt)}`,
      );
    }
  }

  // 2: the next dose of a plan counted from the last one.
  const plan = world.plan;
  const lastTake = takes.map((t) => +t.takenAt!).sort((a, b) => b - a)[0];
  const skippedSince = rows.some(
    (r) => r.skipped && lastTake && +r.scheduledFor > lastTake,
  );
  const stoppedOnce = world.journey.steps.some((s) =>
    ["pause", "resume", "endCourse", "travel"].includes(s.do),
  );
  if (
    plan.kind === "rolling" &&
    lastTake !== undefined &&
    !stoppedOnce &&
    !world.journey.autoTake
  ) {
    const due = clockAfter(new Date(lastTake), plan.days, plan.time, world.tz);
    if (+now < +due) {
      const early = [...asking].filter((at) => Date.parse(at) < +due - MIN);
      if (early.length > 0) {
        say(
          "rolling-next",
          `last take ${inBerlin(new Date(lastTake))}, every ${plan.days} days, but the dose of ${inBerlin(early[0]!)} is asked for`,
        );
      }
    }
    if (card && Date.parse(card) < +due - DAY) {
      say(
        "asked-again-card",
        `last take ${inBerlin(new Date(lastTake))}, every ${plan.days} days, but the card asks for ${inBerlin(card)}`,
      );
    }
    if (!skippedSince) {
      const right = next && Math.abs(Date.parse(next.at) - +due) < MIN;
      const gone =
        +now > +due + 4 * DAY ||
        (plan.days === 1 && +now > +due + 4 * 60 * MIN);
      if (!right && !gone) {
        say(
          "rolling-next",
          `last take ${inBerlin(new Date(lastTake))}, every ${plan.days} days: expected ${inBerlin(due)}, next dose is ${inBerlin(next?.at ?? null)}`,
        );
      }
    }
  }

  // 3 and 4: a calendar plan holds the same doses whatever is recorded.
  if (
    !holdsRolling(plan) &&
    plan.kind !== "asNeeded" &&
    !world.replanned &&
    !world.journey.autoTake
  ) {
    const wanted = calendarDoses(plan, world.start, now, world.tz)
      .filter((at) => +at >= +world.start)
      .map((at) => at.toISOString());
    const taken = plan.kind === "oneShot" && takes.length > 0;
    const have = new Set(slots.map((r) => r.at));
    const lost = wanted.find((at) => !have.has(at));
    if (lost && !taken)
      say("dose-lost", `no trace of the dose of ${inBerlin(lost)}`);
    const madeUp = [...have].find(
      (at) => Date.parse(at) >= +world.start && !wanted.includes(at),
    );
    if (madeUp && +new Date(madeUp) <= +now) {
      say("made-up-dose", `the plan holds no dose at ${inBerlin(madeUp)}`);
    }
  }
  for (const row of slots) {
    if (
      row.status === "missed" &&
      row.missedAfter &&
      row.state === "missed" &&
      Date.parse(row.missedAfter) > +now
    ) {
      const written = rows.find((r) => r.id === row.intakeId);
      if (!written?.autoMissed) {
        say(
          "dose-lost",
          `the dose of ${inBerlin(row.at)} reads missed too early`,
        );
      }
    }
  }

  // 7: the surfaces among each other.
  const said = `next dose ${inBerlin(next?.at ?? null)} ${next?.state ?? ""}`;
  for (const [name, other] of [
    ["list", seen.list],
    ["assistant tool", seen.mcp],
  ] as const) {
    if (world.paused) break;
    if (
      other.at?.slice(0, 16) !== next?.at.slice(0, 16) ||
      other.overdue !== (next?.state === "overdue")
    ) {
      say(
        "disagree",
        `${said}, ${name}: ${inBerlin(other.at)} overdue=${other.overdue}`,
      );
    }
  }
  const nextOpen = next && next.state !== "pending";
  const cardOpen = seen.card && ["due", "overdue"].includes(seen.card.state);
  if (!world.paused) {
    if (Boolean(nextOpen) !== Boolean(cardOpen)) {
      say(
        "disagree-card",
        `${said}, card: ${inBerlin(seen.card?.at ?? null)} ${seen.card?.state ?? ""}`,
      );
    } else if (seen.card && next && seen.card.at !== next.at) {
      say(
        nextOpen ? "disagree-card" : "disagree-card-later",
        `${said}, card: ${inBerlin(seen.card.at)} ${seen.card.state}`,
      );
    }
    const openNow = [...new Set(seen.open)];
    if (nextOpen && !openNow.includes(next.at)) {
      say("disagree", `${said}, history holds no open dose there`);
    }
    const extraAsk = seen.asked.find((at) => !openNow.includes(at));
    if (extraAsk) {
      say(
        "disagree",
        `the reminder worker asks for ${inBerlin(extraAsk)}, no other surface does; ${said}`,
      );
    }
    // A weekly dose is open from the day before; its reminder comes on its day.
    const { start: midnight, end: night } = getUserTodayBounds(now, world.tz);
    const notAsked = openNow.find(
      (at) =>
        !seen.asked.includes(at) &&
        Date.parse(at) >= +midnight &&
        Date.parse(at) <= +night,
    );
    if (
      notAsked &&
      !world.journey.autoTake &&
      Date.parse(notAsked) >= +world.start
    ) {
      say(
        "disagree-reminder-silent",
        `the dose of ${inBerlin(notAsked)} is open, the reminder worker holds it answered`,
      );
    }
  }

  // 3: a miss nobody can place: the plan holds no dose there.
  for (const row of history) {
    const written = rows.find((r) => r.id === row.intakeId);
    if (row.kind === "ad_hoc" && written?.autoMissed && !written.skipped) {
      say(
        "made-up-miss",
        `the history holds a missed dose of ${inBerlin(row.at)} beside the plan`,
      );
    }
  }

  // 13: the rate against the history (30 days are enough for a journey).
  const inWindow = history.filter((r) => +now - Date.parse(r.at) < 29 * DAY);
  if (inWindow.length === history.length && plan.kind !== "asNeeded") {
    const count = (of: string[]) =>
      slots.filter((r) => of.includes(r.status) && Date.parse(r.at) <= +now)
        .length;
    const taken = count(["taken_on_time", "taken_late"]);
    const missed = count(["missed"]);
    if (seen.adherence.taken !== taken || seen.adherence.missed !== missed) {
      say(
        "adherence",
        `history ${taken} taken ${missed} missed, rate ${seen.adherence.taken} taken ${seen.adherence.missed} missed`,
      );
    }
  }

  // 11: stock.
  const stock = await getPrismaClient().medicationInventoryItem.findFirst({
    where: { medicationId: world.medId },
  });
  const all = rows.filter((r) => r.takenAt !== null && !r.skipped).length;
  const left = Number(stock?.unitsRemaining ?? STOCK);
  if (left !== STOCK - all) {
    say("stock", `${all} takes, ${STOCK - left} doses gone from the stock`);
  }
  return broken;
}

/** The today list and the dashboard against the history at the same time. */
export function checkToday(
  world: World,
  seen: Surfaces,
  again: Surfaces,
  today: Today,
  endOfDay: Surfaces["history"],
): Broken[] {
  const broken: Broken[] = [];
  const say = (rule: string, says: string) => broken.push({ rule, says });
  const strip = (s: Surfaces) =>
    JSON.stringify({
      ...s,
      history: s.history.map((r) => ({
        ...r,
        intakeId: r.takenAt ? r.intakeId : null,
      })),
    });
  if (strip(seen) !== strip(again)) {
    say("reading-changes", "the surfaces differ after the today list was read");
  }
  if (world.paused) return broken;
  if (
    today.dashboard.at !== (again.next?.at ?? null) ||
    today.dashboard.overdue !== (again.next?.state === "overdue")
  ) {
    say(
      "disagree",
      `next dose ${inBerlin(again.next?.at ?? null)} ${again.next?.state ?? ""}, dashboard: ${inBerlin(today.dashboard.at)} overdue=${today.dashboard.overdue}`,
    );
  }
  const { start, end } = getUserTodayBounds(again.now, world.tz);
  const ofToday = endOfDay.filter(
    (r) =>
      r.kind === "slot" &&
      Date.parse(r.at) >= +start &&
      Date.parse(r.at) <= +end,
  );
  const known = new Set([
    ...ofToday.filter((r) => !r.takenAt).map((r) => r.at),
    ...again.open,
    ...(again.next ? [again.next.at] : []),
  ]);
  const stale = today.rows.find(
    (r) =>
      ["pending", "snoozed"].includes(r.status) &&
      !known.has(new Date(r.at).toISOString()) &&
      Date.parse(r.at) >= +world.start,
  );
  if (stale) {
    say(
      "disagree-today",
      `the today list offers ${inBerlin(stale.at)} (state ${stale.state}), next dose is ${inBerlin(again.next?.at ?? null)}`,
    );
  }
  for (const at of again.open) {
    if (Date.parse(at) < +start || Date.parse(at) > +end) continue;
    const row = today.rows.find((r) => new Date(r.at).toISOString() === at);
    if (!row || (row.status === "pending" && !row.state)) {
      say(
        "today-misses",
        `the dose of ${inBerlin(at)} is open, the today list ${row ? "gives it no state" : "does not hold it"}`,
      );
    }
  }
  const locked = today.lock.find((at) => !again.open.includes(at));
  if (locked) {
    say(
      "disagree-lock",
      `the lock screen shows ${inBerlin(locked)} as open, no other surface does`,
    );
  }
  const taken = ofToday.filter((r) => r.status.startsWith("taken")).length;
  if (today.taken !== taken) {
    say(
      "disagree-tally",
      `history: ${taken} doses of today taken, dashboard: ${today.taken} of ${today.scheduled}`,
    );
  }
  return broken;
}

/** What the step just done must have led to. */
export async function checkStep(
  world: World,
  result: StepResult,
  before: Surfaces,
  after: Surfaces,
): Promise<Broken[]> {
  const broken: Broken[] = [];
  const say = (rule: string, says: string) => broken.push({ rule, says });
  const done = result.recorded;
  if (done) {
    const asking = new Set([
      ...after.open,
      ...after.asked,
      ...(after.next && after.next.state !== "pending" ? [after.next.at] : []),
    ]);
    const named = done.named?.toISOString();
    if (named && asking.has(named)) {
      say(
        done.act === "skip" ? "skip-overdue" : "asked-again",
        `the dose of ${inBerlin(named)} was answered (${done.act}) and is still asked for`,
      );
    }
    const stored = (await liveRows(world)).some(
      (r) => r.takenAt !== null && Math.abs(+r.takenAt - +done.at) < 2 * MIN,
    );
    if (done.act === "take" && !done.already && !stored) {
      say("take-lost", `no take stored at ${inBerlin(done.at)}`);
    }
    if (!holdsRolling(world.plan)) {
      const answer = (r: Surfaces["history"][number]) =>
        r.takenAt ? "taken" : r.status === "skipped" ? "skipped" : "open";
      const was = new Map(
        before.history
          .filter((r) => r.kind === "slot")
          .map((r) => [`${r.at}|${r.scheduleId}`, answer(r)]),
      );
      const now = new Map(
        after.history
          .filter((r) => r.kind === "slot")
          .map((r) => [`${r.at}|${r.scheduleId}`, answer(r)]),
      );
      const changed = [...was].filter(([at, a]) => now.get(at) !== a);
      if (changed.length > 1) {
        say(
          "dose-lost",
          `one ${done.act} changed ${changed.length} doses: ${changed
            .map(
              ([at, a]) =>
                `${inBerlin(at.split("|")[0]!)} ${a} to ${now.get(at) ?? "gone"}`,
            )
            .join(", ")}`,
        );
      }
      if (done.act === "take" && !named) {
        const free = before.history.filter(
          (r) =>
            r.kind === "slot" &&
            ["due", "overdue"].includes(r.state ?? "") &&
            Math.abs(Date.parse(r.at) - +done.at) <= 60 * MIN,
        );
        const extra = (await liveRows(world)).some(
          (r) =>
            r.attributionSource === "USER_PIN" &&
            r.takenAt &&
            Math.abs(+r.takenAt - +done.at) < 2 * MIN,
        );
        if (free.length === 1 && asking.has(free[0]!.at) && !extra) {
          say(
            "asked-again",
            `taken at ${inBerlin(done.at)}, the dose of ${inBerlin(free[0]!.at)} is still asked for`,
          );
        }
      }
    }
  }
  if (result.before && result.afterUndo) {
    const plain = (s: Surfaces) => ({
      next: s.next,
      card: s.card,
      open: s.open,
      asked: s.asked,
      adherence: s.adherence,
      history: s.history.map((r) => `${r.kind} ${r.at} ${r.status}`),
    });
    const was = plain(result.before);
    const is = plain(result.afterUndo);
    for (const part of Object.keys(was) as Array<keyof typeof was>) {
      if (JSON.stringify(was[part]) !== JSON.stringify(is[part])) {
        say(
          "undo",
          `${part} before ${JSON.stringify(was[part])}, after the undo ${JSON.stringify(is[part])}`,
        );
        break;
      }
    }
  }
  if (result.listBefore && result.listAfter) {
    const plain = (t: Today) =>
      JSON.stringify({
        rows: t.rows.map((r) => [r.at, r.status, r.state]).sort(),
        tally: [t.scheduled, t.taken, t.skipped],
      });
    if (plain(result.listBefore) !== plain(result.listAfter)) {
      say(
        "undo-today",
        `today list before ${plain(result.listBefore)}, after the undo ${plain(result.listAfter)}`,
      );
    }
  }
  if (result.watched) {
    const { from, to } = result.watched;
    for (const row of after.history) {
      if (row.kind !== "slot" || row.takenAt || row.status === "skipped") {
        continue;
      }
      const at = Date.parse(row.at);
      if (at < +from || at > +to - 90 * MIN || world.paused) continue;
      if (world.journey.autoTake) continue;
      if (!world.sent.some((s) => +s.slot === at)) {
        say(
          "reminder-absent",
          `no reminder for the open dose of ${inBerlin(row.at)}`,
        );
      }
    }
  }
  return broken;
}

/** What a journey written by hand has to end with. */
export function checkEnd(world: World, seen: Surfaces): Broken[] {
  const { open = [], notOpen = [], taken = [] } = world.journey.ends ?? {};
  const local = (at: string) =>
    new Date(at)
      .toLocaleString("sv-SE", { timeZone: world.tz })
      .slice(0, 16)
      .replace(" ", "T");
  const isOpen = new Set(seen.open.map(local));
  const isTaken = new Set(
    seen.history.filter((r) => r.takenAt).map((r) => local(r.at)),
  );
  return [
    ...open.filter((at) => !isOpen.has(at)).map((at) => `${at} is not open`),
    ...notOpen.filter((at) => isOpen.has(at)).map((at) => `${at} is open`),
    ...taken.filter((at) => !isTaken.has(at)).map((at) => `${at} is not taken`),
  ].map((says) => ({ rule: "ends", says }));
}

/** Doctor report, FHIR bundle and Coach against the history. */
export async function checkReports(
  world: World,
  seen: Surfaces,
): Promise<Broken[]> {
  const broken: Broken[] = [];
  const say = (rule: string, says: string) => broken.push({ rule, says });
  if (world.plan.kind === "asNeeded") return broken;
  const told = await reports(world);
  const since = +seen.now - 30 * DAY;
  const rows = (await liveRows(world)).filter(
    (r) => +(r.takenAt ?? r.scheduledFor) >= since,
  );
  const until = (r: { takenAt: Date | null; scheduledFor: Date }) =>
    +(r.takenAt ?? r.scheduledFor) <= +seen.now;
  const taken = rows.filter((r) => r.takenAt && !r.skipped && until(r)).length;
  const skipped = rows.filter((r) => r.skipped && until(r)).length;
  const ahead = rows.filter((r) => !until(r) && r.skipped).length;
  if (
    told.fhir.taken !== taken ||
    told.fhir.skipped < skipped ||
    told.fhir.skipped > skipped + ahead
  ) {
    say(
      "report-fhir",
      `${taken} takes, ${skipped} skips, FHIR ${JSON.stringify(told.fhir)}`,
    );
  }
  const { adherence } = seen;
  if (
    told.doctor &&
    (told.doctor.taken !== adherence.taken ||
      told.doctor.missed !== adherence.missed)
  ) {
    say(
      "report-doctor",
      `rate ${JSON.stringify(adherence)}, doctor report ${JSON.stringify(told.doctor)}`,
    );
  }
  if (
    told.coach &&
    (told.coach.taken !== adherence.taken ||
      told.coach.missed !== adherence.missed)
  ) {
    say(
      "report-coach",
      `rate ${JSON.stringify(adherence)}, Coach ${JSON.stringify(told.coach)}`,
    );
  }
  return broken;
}
