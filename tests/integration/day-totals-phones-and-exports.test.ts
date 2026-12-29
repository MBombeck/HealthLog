/**
 * A day's steps and water, counted by phones and imported from export files,
 * through the real routes and against a real Postgres.
 *
 * An export only raises a day a phone counted, and a day it raised stands
 * against the phone and against a later export
 * (`docs/integrations/health-connect.md`, "Importing again"). Besides that
 * sequence, two phones and exports take turns in random order, with answers
 * that never arrive and batches that arrive late. The seeds are fixed, so a
 * failure repeats; its message lists the steps.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { POST as postHealthConnect } from "@/app/api/health-connect/batch/route";
import { POST as mintPairing } from "@/app/api/health-connect/pairing/route";
import { POST as pair } from "@/app/api/health-connect/pair/route";
import { DELETE as deleteMeasurement } from "@/app/api/measurements/[id]/route";
import { HealthConnectSink } from "@/lib/import/health-connect/sink";
import { writeHealthConnectDayTotals } from "@/lib/nutrition/meals/day-totals";

import { anonymous, callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/insights/status-invalidation", () => ({
  invalidateStatusInsightsForTypes: vi.fn().mockResolvedValue(undefined),
}));

const prisma = getPrismaClient();
beforeEach(() => truncateAllTables(prisma));

const DAY = "2026-12-19";
/** Steps in thousands and water in litres, so one number stands for both. */
const FIGURES = [
  { metric: "STEPS_COUNT_TOTAL", unit: 1000 },
  { metric: "HYDRATION_VOLUME_TOTAL", unit: 1 },
] as const;

async function person() {
  const user = await makeUser({
    timezone: "UTC",
    modulePreferencesJson: { nutrients: true },
  });
  return { userId: user.id, session: await makeSession(user) };
}

type Person = Awaited<ReturnType<typeof person>>;

async function pairPhone(p: Person, model: string): Promise<RouteAuth> {
  const minted = await callRoute<{ code: string }>(mintPairing, {
    method: "POST",
    route: "/api/health-connect/pairing",
    auth: p.session,
  });
  const paired = await callRoute<{ token: string; deviceId: string }>(pair, {
    method: "POST",
    route: "/api/health-connect/pair",
    auth: anonymous,
    body: {
      code: minted.data.code,
      installId: `install-phones-exports-${model}`,
      deviceModel: model,
    },
  });
  expect(paired.status).toBe(200);
  const { apiToken } = await prisma.device.findUniqueOrThrow({
    where: { id: paired.data.deviceId },
    select: { apiToken: { select: { id: true, permissions: true } } },
  });
  return {
    kind: "bearer",
    userId: p.userId,
    token: paired.data.token,
    tokenId: apiToken!.id,
    permissions: apiToken!.permissions,
  };
}

let sends = 0;
/** One answer per aggregate: the reason of a skipped one, else its status. */
async function post(phone: RouteAuth, aggregates: unknown[]) {
  const res = await callRoute<{
    results: Array<{ status: string; reason?: string }>;
  }>(postHealthConnect, {
    method: "POST",
    route: "/api/health-connect/batch",
    auth: phone,
    headers: { "Idempotency-Key": `phones-exports-${++sends}-${Date.now()}` },
    body: { phase: "live", aggregates },
  });
  expect(res.status).toBe(200);
  return res.data.results.map((r) => r.reason ?? r.status);
}

let clock = Date.parse("2026-12-20T00:00:00Z");
const tick = () => new Date((clock += 60_000)).toISOString();

/** What an export file holds for the day: steps in thousands, litres. */
async function importExport(userId: string, [steps, litres]: number[]) {
  const sink = new HealthConnectSink(prisma, userId, "file-import");
  await sink.writeDayTotals(
    "ACTIVITY_STEPS",
    [{ dayKey: DAY, value: steps! * 1000 }],
    "UTC",
  );
  await writeHealthConnectDayTotals(
    prisma,
    userId,
    [{ day: DAY, code: "water", amount: litres! * 1000, origin: null }],
    { zeroRemoves: true, fromExport: true },
  );
}

/** What the day shows, and whether a phone counted it. */
async function shown(userId: string) {
  const steps = await prisma.measurement.findFirst({
    where: { userId, type: "ACTIVITY_STEPS", deletedAt: null },
    select: { value: true, statsComputedAt: true },
  });
  const water = await prisma.nutrientIntakeDay.findFirst({
    where: { userId, nutrient: "water" },
    select: { amount: true, computedAt: true },
  });
  return {
    day: [(steps?.value ?? 0) / 1000, (water?.amount ?? 0) / 1000],
    counted: [!!steps?.statsComputedAt, !!water?.computedAt],
  };
}

describe("a day an export raised above the phone's figure", () => {
  const LOWER = "lower_than_stored";

  it("stands until the phone counts more, or steps are deleted and imported again", async () => {
    const p = await person();
    const phone = await pairPhone(p, "Main");
    const send = (n: number, ...replaces: number[]) =>
      post(
        phone,
        FIGURES.map(({ metric, unit }) => ({
          metric,
          day: DAY,
          value: n * unit,
          replaces: replaces.length ? replaces.map((r) => r * unit) : null,
          computedAt: tick(),
        })),
      );
    const day = async () => (await shown(p.userId)).day;

    await send(3);
    await importExport(p.userId, [4, 4]);
    expect(await day()).toEqual([4, 4]);
    // Neither the phone nor a smaller export takes it back.
    expect(await send(2, 3)).toEqual([LOWER, LOWER]);
    await importExport(p.userId, [3.5, 3.5]);
    expect(await day()).toEqual([4, 4]);
    expect(await send(5, 3)).toEqual(["updated", "updated"]);
    expect(await send(2, 5)).toEqual(["updated", "updated"]);

    await importExport(p.userId, [4, 4]);
    const row = await prisma.measurement.findFirstOrThrow({
      where: { userId: p.userId, type: "ACTIVITY_STEPS" },
    });
    await callRoute(deleteMeasurement, {
      method: "DELETE",
      route: "/api/measurements/{id}",
      params: { id: row.id },
      auth: p.session,
    });
    // Deleted by hand, the phone does not bring the day back; an export does.
    await send(1.5, 2);
    expect((await day())[0]).toBe(0);
    await importExport(p.userId, [1, 1]);
    expect((await day())[0]).toBe(1);
    // From there on the phone corrects its day again, up and down.
    await send(1.5, 2, 1.5);
    expect((await day())[0]).toBe(1.5);
    await send(0.5, 1.5);
    expect((await day())[0]).toBe(0.5);
  });
});

/** Numerical Recipes' linear congruential generator, 0 to below 1. */
function random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

interface Phone {
  auth: RouteAuth;
  /** What the phone's own health store holds. */
  truth: number[];
  /** The last total the server confirmed, per figure. */
  confirmed: Array<number | null>;
  /** Totals sent since whose answer never came. */
  unanswered: number[][];
}

/** Send what the phone holds, naming what it may have sent before. */
async function sync(phone: Phone, answerLost: boolean) {
  const aggregates = FIGURES.map(({ metric, unit }, i) => {
    const sent = [phone.confirmed[i]!, ...phone.unanswered[i]!];
    const named = [...new Set(sent.filter((n) => n !== null))]
      .slice(-4)
      .map((n) => n * unit);
    return {
      metric,
      day: DAY,
      value: phone.truth[i]! * unit,
      replaces: named.length > 1 ? named : (named[0] ?? null),
      computedAt: tick(),
    };
  });
  const answers = await post(phone.auth, aggregates);
  answers.forEach((answer, i) => {
    if (answerLost) {
      phone.unanswered[i]!.push(phone.truth[i]!);
    } else if (["inserted", "updated", "unchanged"].includes(answer)) {
      phone.confirmed[i] = phone.truth[i]!;
      phone.unanswered[i] = [];
    }
  });
  return { aggregates, answers };
}

describe("two phones and exports in random order", () => {
  it.each([
    [1, "exports"],
    [2, "exports"],
    [3, "exports"],
    [4, "exports"],
    [5, "no export"],
    [6, "no export"],
    [7, "no export"],
    [8, "no export"],
  ])("seed %i, %s", async (seed, files) => {
    const rand = random(seed * 7919);
    const upTo = (n: number) => Math.floor(rand() * n);
    const p = await person();
    const phones: Phone[] = [];
    for (const model of ["Main", "Spare"]) {
      phones.push({
        auth: await pairPhone(p, model),
        truth: [0, 0],
        confirmed: [null, null],
        unanswered: [[], []],
      });
    }
    const sent: Array<{ auth: RouteAuth; aggregates: unknown[] }> = [];
    const steps: string[] = [];

    for (let turn = 0; turn < 20; turn++) {
      if (files === "exports" && rand() < 0.25) {
        const file = [1 + upTo(4), (1 + upTo(4)) / 2];
        const before = await shown(p.userId);
        await importExport(p.userId, file);
        const after = await shown(p.userId);
        steps.push(`export ${file}: ${before.day} to ${after.day}`);
        // A phone's day is only raised; an earlier export's is replaced.
        expect(after.day, steps.join("\n")).toEqual(
          file.map((n, i) =>
            before.counted[i] ? Math.max(before.day[i]!, n) : n,
          ),
        );
        continue;
      }
      const which = upTo(2);
      const phone = phones[which]!;
      if (rand() < 0.7) {
        phone.truth = [1, 0.5].map((n) => (rand() < 0.2 ? 0 : upTo(5) * n));
      }
      const lost =
        rand() < 0.25 && phone.unanswered.every((open) => open.length < 3);
      const { aggregates, answers } = await sync(phone, lost);
      sent.push({ auth: phone.auth, aggregates });
      steps.push(
        `phone ${which} holds ${phone.truth}: ${answers}${lost ? ", lost" : ""}`,
      );
      if (rand() < 0.3) {
        const late = sent[upTo(sent.length)]!;
        steps.push(`late batch: ${await post(late.auth, late.aggregates)}`);
      }
    }

    // Once every phone has synced, no day reads less than a phone holds, and
    // without a file it reads exactly the larger of the two.
    for (const phone of phones) await sync(phone, false);
    const { day } = await shown(p.userId);
    [0, 1].forEach((i) => {
      const largest = Math.max(...phones.map((phone) => phone.truth[i]!));
      if (files === "exports") {
        expect(day[i], steps.join("\n")).toBeGreaterThanOrEqual(largest);
      } else {
        expect(day[i], steps.join("\n")).toBe(largest);
      }
    });
  });
});
