/**
 * Random medication journeys: what a person does over some days with one
 * medication, written as data so that a seed names a journey and a failing one
 * can be cut down to its shortest form.
 *
 * A step names no row and no absolute instant. It is resolved against what is
 * there when it runs, and does nothing when nothing fits, so any step can be
 * taken out of a journey and the rest still runs.
 */
export type Plan =
  | { kind: "daily"; times: string[] }
  | { kind: "weekdays"; days: number[]; time: string }
  | { kind: "rolling"; days: number; time: string }
  | { kind: "cyclic"; on: number; off: number; time: string }
  | { kind: "oneShot"; time: string }
  | { kind: "asNeeded" }
  | { kind: "pair"; plans: [Plan, Plan] };

type Act = "take" | "skip";

export type Step =
  /** Time passes, nobody touches the app. */
  | { do: "wait"; min: number }
  /** The same up to a local time, "2026-07-08T09:05". */
  | { do: "until"; at: string }
  /** Time passes and the reminder worker runs every half hour. */
  | { do: "watch"; hours: number }
  /** The button on the medication card, with the body the card sends. */
  | { do: "card"; act: Act; undo?: true }
  /** The form: a take some minutes back, plain, for a dose, or an extra one. */
  | {
      do: "log";
      back: number;
      as: "plain" | "named" | "pinned" | "extra";
      undo?: true;
    }
  /** A skip the phone sends with its own clock instead of the dose's. */
  | { do: "looseSkip"; back: number }
  /** The phone's queue. */
  | { do: "bulk"; act: Act; back: number; named: boolean }
  /** A dose Apple Health recorded. */
  | { do: "apple"; act: Act; back: number; named: boolean }
  | { do: "telegram"; act: Act }
  /** A row of the today list. */
  | { do: "today"; act: Act | "snooze"; nth: number }
  | { do: "tick" }
  | { do: "autoMiss" }
  | { do: "autoTake" }
  | { do: "edit"; nth: number; by: number }
  | { do: "toggle"; nth: number }
  | { do: "move"; nth: number; to: "earlier" | "later" | "free" }
  | { do: "remove"; nth: number }
  /** A dose deleted and brought back from the message that says so. */
  | { do: "restore"; nth: number }
  | { do: "plan"; plan: Plan }
  | { do: "pause" }
  | { do: "resume" }
  | { do: "endCourse" }
  | { do: "travel"; tz: string };

export interface Journey {
  start: string;
  tz: string;
  plan: Plan;
  autoTake: boolean;
  steps: Step[];
  /** The doses that have to be open, answered or taken at the end, local. */
  ends?: { open?: string[]; notOpen?: string[]; taken?: string[] };
}

/** mulberry32: small, fixed for ever, good enough to draw steps with. */
function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TIMES = ["06:30", "08:00", "09:00", "12:30", "18:00", "21:00", "23:30"];
/** Ordinary days, and the days around both clock changes. */
const STARTS = [
  "2026-06-10T05:00:00Z",
  "2026-07-15T09:20:00Z",
  "2026-09-01T18:10:00Z",
  "2026-03-26T06:00:00Z",
  "2026-10-22T07:00:00Z",
];
const ZONES = ["Europe/Berlin", "America/New_York", "Asia/Tokyo"];
const MINUTE_STEPS = [
  1, 5, 20, 45, 90, 180, 300, 480, 720, 1440, 2880, 4320, 7200, 10080,
];

export function drawJourney(seed: number): Journey {
  const next = random(seed);
  const int = (n: number) => Math.floor(next() * n);
  const one = <T>(of: readonly T[]): T => of[int(of.length)]!;
  const maybe = (p: number) => next() < p;

  const simplePlan = (): Plan => {
    const time = one(TIMES);
    switch (int(8)) {
      case 0:
        return { kind: "daily", times: [time] };
      case 1:
        return {
          kind: "daily",
          times: one([
            ["08:00", "20:00"],
            ["07:00", "13:00", "19:00"],
            ["08:00", "10:00"],
          ]),
        };
      case 2:
        return {
          kind: "weekdays",
          days: one([[1], [1, 4], [1, 2, 3, 4, 5], [0, 6]]),
          time,
        };
      case 3:
        return { kind: "cyclic", on: 1, off: 1, time };
      default:
        return { kind: "rolling", days: one([1, 2, 7, 7, 14, 28]), time };
    }
  };
  const drawPlan = (): Plan => {
    const roll = next();
    if (roll < 0.05) return { kind: "oneShot", time: one(TIMES) };
    if (roll < 0.09) return { kind: "asNeeded" };
    if (roll < 0.19)
      return { kind: "pair", plans: [simplePlan(), simplePlan()] };
    return simplePlan();
  };
  const act = (): Act => (maybe(0.72) ? "take" : "skip");
  const back = () => one([0, 0, 0, 3, 30, 61, 150, 400, 900, 1500, 3000, 6000]);
  const undo = () => (maybe(0.25) ? { undo: true as const } : {});
  const plan = drawPlan();

  const step = (): Step => {
    const roll = next();
    if (roll < 0.3) return { do: "wait", min: one(MINUTE_STEPS) + int(7) };
    if (roll < 0.33) return { do: "watch", hours: one([3, 12, 26]) };
    if (roll < 0.45) return { do: "card", act: act(), ...undo() };
    if (roll < 0.57) {
      return {
        do: "log",
        back: back(),
        as: one(["plain", "plain", "named", "pinned", "extra"] as const),
        ...undo(),
      };
    }
    if (roll < 0.6) return { do: "looseSkip", back: one([0, 0, 30, 200]) };
    if (roll < 0.65) {
      return { do: "bulk", act: act(), back: back(), named: maybe(0.5) };
    }
    if (roll < 0.68) {
      return { do: "apple", act: act(), back: back(), named: maybe(0.5) };
    }
    if (roll < 0.71) return { do: "telegram", act: act() };
    if (roll < 0.76) {
      return { do: "today", act: maybe(0.15) ? "snooze" : act(), nth: int(3) };
    }
    if (roll < 0.8) return { do: "tick" };
    if (roll < 0.84) return { do: "autoMiss" };
    if (roll < 0.85) return { do: "autoTake" };
    if (roll < 0.88) {
      return { do: "edit", nth: int(3), by: one([-1440, -300, -45, 45, 300]) };
    }
    if (roll < 0.9) return { do: "toggle", nth: int(3) };
    if (roll < 0.93) {
      return {
        do: "move",
        nth: int(3),
        to: one(["earlier", "later", "free"] as const),
      };
    }
    if (roll < 0.94) return { do: "remove", nth: int(3) };
    if (roll < 0.95) return { do: "restore", nth: int(2) };
    if (roll < 0.975) {
      const changed =
        plan.kind === "rolling" && maybe(0.6)
          ? { ...plan, days: one([2, 7, 14, 28]) }
          : simplePlan();
      return { do: "plan", plan: changed };
    }
    if (roll < 0.982) return { do: "pause" };
    if (roll < 0.991) return { do: "resume" };
    if (roll < 0.995) return { do: "endCourse" };
    return { do: "travel", tz: one(ZONES) };
  };

  return {
    start: one(STARTS),
    tz: maybe(0.85) ? "Europe/Berlin" : one(ZONES),
    plan,
    autoTake: maybe(0.04),
    steps: Array.from({ length: 3 + int(8) }, step),
  };
}

/**
 * The shortest journey that still breaks the same rule: steps are taken out
 * while the rule stays broken, then waits and back-dating are made smaller.
 */
export async function shrink(
  journey: Journey,
  stillBroken: (candidate: Journey) => Promise<boolean>,
): Promise<Journey> {
  let best = journey;
  const attempt = async (candidate: Journey) => {
    if (!(await stillBroken(candidate))) return false;
    best = candidate;
    return true;
  };
  for (let changed = true; changed;) {
    changed = false;
    for (let i = best.steps.length - 1; i >= 0; i--) {
      const steps = best.steps.filter((_, at) => at !== i);
      if (await attempt({ ...best, steps })) changed = true;
    }
  }
  if (best.autoTake) await attempt({ ...best, autoTake: false });
  if (best.tz !== "Europe/Berlin") {
    await attempt({ ...best, tz: "Europe/Berlin" });
  }
  if (best.start !== STARTS[0]) await attempt({ ...best, start: STARTS[0]! });
  for (let i = 0; i < best.steps.length; i++) {
    const step = best.steps[i]!;
    const swap = (to: Step) =>
      attempt({
        ...best,
        steps: best.steps.map((s, at) => (at === i ? to : s)),
      });
    if ("undo" in step && step.undo) {
      const { undo: _undo, ...plain } = step;
      await swap(plain);
    }
    if ("back" in step && step.back > 0) await swap({ ...step, back: 0 });
  }
  return best;
}
