/**
 * Random medication journeys against the rules a person expects to hold
 * (`tests/kit/dose-journeys/rules.ts`). A fixed set of seeds runs here; more
 * with `DOSE_JOURNEYS=<first seed>:<count>`, which writes what it found,
 * shortened, to `dose-journeys-<first seed>.json`.
 */
import { writeFileSync } from "node:fs";

import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("next/headers", async () =>
  (await import("./medication-dose-state-fixtures")).nextHeadersMock(),
);
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: vi.fn(),
}));

const { drawJourney, shrink } = await import("../kit/dose-journeys/journey");
const { KNOWN } = await import("../kit/dose-journeys/known");
const { play, tell } = await import("../kit/dose-journeys/play");

const [first, count] = (process.env.DOSE_JOURNEYS ?? "1:12")
  .split(":")
  .map(Number) as [number, number];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

it.each(Object.entries(KNOWN))("answers %s", async (_, journey) => {
  expect(await play(journey)).toEqual([]);
});

it(`keeps every rule on journeys ${first} to ${first + count - 1}`, async () => {
  const kinds = new Map<string, Record<string, unknown>>();
  const crashed: string[] = [];
  const traces: Record<string, unknown> = {};
  const began = performance.now();
  for (let seed = first; seed < first + count; seed++) {
    const journey = drawJourney(seed);
    if (process.env.DOSE_JOURNEYS_PLANS === "mixed") {
      // A plan counted from the last dose beside another, whatever was drawn.
      const days = [2, 7, 7, 14][seed % 4]!;
      const time = ["09:00", "21:00", "08:00"][seed % 3]!;
      const other = [
        { kind: "daily", times: ["21:00"] },
        { kind: "daily", times: ["08:00"] },
        { kind: "rolling", days: 14, time: "20:00" },
        { kind: "daily", times: ["08:00", "20:00"] },
        { kind: "weekdays", days: [1, 4], time: "09:00" },
      ][seed % 5] as (typeof journey)["plan"];
      journey.plan = {
        kind: "pair",
        plans: [{ kind: "rolling", days, time }, other],
      };
      // Two fixed plans whose windows overlap, and a skip beside a dose.
      if (seed % 6 === 5) {
        journey.plan = {
          kind: "pair",
          plans: [
            { kind: "daily", times: ["07:00"] },
            { kind: "daily", times: ["09:00"] },
          ],
        };
        journey.steps = journey.steps.flatMap((step) => [
          step,
          { do: "looseSkip", back: [0, 20, 60][seed % 3]! },
        ]);
      }
      // Two taps within a minute are one dose; here each is meant.
      journey.steps = journey.steps.flatMap((step) => [
        { do: "wait", min: 2 },
        step,
      ]);
    }
    if (process.env.DOSE_JOURNEYS_TRACE) {
      const names = new Map<string, string>();
      const seen: string[] = [];
      const trace = (what: unknown) =>
        seen.push(
          JSON.stringify(what).replace(/\bc[a-z0-9]{24}\b/g, (id) => {
            if (!names.has(id)) names.set(id, `#${names.size}`);
            return names.get(id)!;
          }),
        );
      const found = await play(journey, { trace }).catch(String);
      traces[seed] = { plan: journey, seen, found };
      continue;
    }
    let found: Awaited<ReturnType<typeof play>>;
    try {
      found = await play(journey);
    } catch (error) {
      crashed.push(`${seed}: ${String(error).slice(0, 300)}`);
      continue;
    }
    const muted = (process.env.DOSE_JOURNEYS_MUTE ?? "").split(",");
    for (const f of found) {
      if (muted.includes(f.rule)) continue;
      const kind = `${f.rule} on ${journey.plan.kind}`;
      const known = kinds.get(kind);
      if (known) {
        const seeds = known.seeds as number[];
        if (seeds.at(-1) !== seed) seeds.push(seed);
        continue;
      }
      const short = process.env.DOSE_JOURNEYS
        ? await shrink(journey, async (candidate) => {
            const has = (all: typeof found) =>
              all.some((g) => g.rule === f.rule);
            return play(candidate, { until: has }).then(has, () => false);
          })
        : journey;
      const again = (await play(short)).find((g) => g.rule === f.rule);
      kinds.set(kind, {
        seeds: [seed],
        journey: short,
        says: again?.says ?? f.says,
        after: again?.after ?? f.after,
        story: await tell(short),
      });
    }
  }
  if (process.env.DOSE_JOURNEYS_TRACE) {
    writeFileSync(`dose-trace-${first}.json`, JSON.stringify(traces));
  }
  const seconds = Math.round((performance.now() - began) / 1000);
  if (process.env.DOSE_JOURNEYS) {
    writeFileSync(
      `dose-journeys-${first}.json`,
      JSON.stringify(
        { first, count, seconds, crashed, kinds: Object.fromEntries(kinds) },
        null,
        1,
      ),
    );
  }
  expect({ crashed, kinds: [...kinds] }).toEqual({ crashed: [], kinds: [] });
}, 3_000_000);
