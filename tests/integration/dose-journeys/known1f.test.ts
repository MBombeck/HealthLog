/**
 * Random chains of everything a person can do with a dose, over every kind of
 * plan set. No case is listed: after each step the rules below must hold.
 *
 *   named    A dose answered by name is asked for on no surface any more, and
 *            the answer is accepted.
 *   repeats  An overdue dose of a plan counted from the last one is reminded of
 *            again once per rhythm, and not more often.
 *   stock    What is gone from the pack is what the doses on record took.
 *   double tap  The same tap within a minute is one dose, later it is two;
 *            only with an as-needed plan, where every other dose is stored.
 *   others   An answer to one dose takes no other open dose away.
 *   undo     Taking an answer back brings the dose back, and nothing else.
 *   reminder A dose the list or today asks for has been reminded of.
 *   unnamed  Beside a plan counted from the last dose, a take without a name
 *            is for the nearest open dose, else for the only overdue one.
 *   push     What the other devices are told names no dose that is still open.
 *   one date The dose of a single plan counted from the last one is open under
 *            one date, the same on every surface and on every day it waits.
 *   two pictures  Answered by two of the dates it was offered under, it is one
 *            dose.
 *   offline  A phone without a connection goes on with the plan from before
 *            the change. Sent later, oldest or newest first, each of its takes
 *            is on record, unless another one answered that date.
 *   form     The web's entry form offers the dose that is asked for.
 *   reader   Somebody who may only look changes nothing.
 *
 * A failing chain is cut down to the fewest steps that still fail and printed
 * with its seed. A few hundred chains run by default. More by hand:
 *
 *   CHAINS=3000 CHAINS_FROM=1000 pnpm test:integration \
 *     tests/integration/medication-dose-chains.test.ts
 *
 * CHAINS_OUT names a file for the findings and keeps the run green.
 */
import { appendFileSync } from "node:fs";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const sentTo = vi.hoisted(() => ({
  calls: [] as {
    med: string;
    at: number;
    when: number;
    phase: string;
  }[],
}));
/** What the other devices of the person are told, in order. */
const told = vi.hoisted(() => ({
  events: [] as { outcome: string; slot: number | null }[],
  last: Promise.resolve() as Promise<unknown>,
}));
vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/medication-intake-recorded", async (original) => {
  const real =
    await original<
      typeof import("@/lib/notifications/medication-intake-recorded")
    >();
  return {
    ...real,
    announceRecorded: (input: Parameters<typeof real.announceRecorded>[0]) => {
      told.last = told.last.then(async () => {
        for (const written of input.events) {
          const event = await real.intakeRecordedEventOf(input.userId, written);
          if (!event) continue;
          told.events.push({
            outcome: event.outcome,
            slot: event.slotInstant && +event.slotInstant,
          });
        }
      });
      return told.last;
    },
  };
});
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(
    async (p: { metadata?: Record<string, unknown> }) => {
      const at = p.metadata?.scheduledAt;
      if (at) {
        sentTo.calls.push({
          med: String(p.metadata!.medicationId),
          at: +new Date(at as string),
          when: Date.now(),
          phase: String(p.metadata!.phase),
        });
      }
      return { dispatched: true, channelsAttempted: 1, channelsSucceeded: 1 };
    },
  ),
}));

import { POST as rangePOST } from "@/app/api/medications/[id]/intake/backfill/route";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { GET as cardGET } from "@/app/api/medications/[id]/compliance/route";
import {
  DELETE as entryDELETE,
  PUT as entryPUT,
} from "@/app/api/medications/[id]/intake/[eventId]/route";
import { POST as bulkDeletePOST } from "@/app/api/medications/[id]/intake/bulk-delete/route";
import { DELETE as purgeDELETE } from "@/app/api/medications/[id]/intake/purge/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { PUT as medicationPUT } from "@/app/api/medications/[id]/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { POST as statusPOST } from "@/app/api/medications/intake/route";
import { GET as listGET } from "@/app/api/medications/route";
import { GET as countsGET } from "@/app/api/nav/counts/route";
import { getMedicationScheduleTool } from "@/lib/mcp/tools/get-medication-schedule";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import * as entryForm from "@/components/medications/intake-form/slot-attribution";
import { runIntakeAutoSkipPass } from "@/lib/jobs/intake-auto-skip";
import { processMedicationIntakeImportJob } from "@/lib/jobs/medication-intake-import";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import {
  cardDisplayedSlot,
  cardTakeSlot,
  liveDoseState,
  type ResolvedDoseWire,
} from "@/lib/medications/dose-state/pill";
import { takeFields } from "@/lib/medications/dose-state/take-rule";
import { medicationImportIdempotencyKey } from "@/lib/medications/intake-import-payload";
import { readTodayIntakes } from "@/lib/medications/intake-today";
import {
  markMedicationSkipped,
  markMedicationTaken,
} from "@/lib/telegram-dose-writes";
import { userDayKey } from "@/lib/tz/format";
import { localDayWindow } from "@/lib/tz/local-day";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";

import { callRoute, type RouteAuth } from "../../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../../kit/factories";
import { hashToken } from "@/lib/auth/hmac";
import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { getPrismaClient, truncateAllTables } from "../setup";

const isAnswer = (state: string) => ["taken", "skipped"].includes(state);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// ── Plans ────────────────────────────────────────────────────────────

interface PlanSpec {
  times: string[];
  /** Counted from the last dose, every so many days. */
  every?: number;
  byDay?: string;
  asNeeded?: boolean;
  units?: number;
}
const fixed = (...times: string[]): PlanSpec => ({ times });
const from = (every: number, time: string): PlanSpec => ({
  times: [time],
  every,
});
const some = (byDay: string, time: string): PlanSpec => ({
  times: [time],
  byDay,
});
/** Days between two doses of a plan with one dose in them, else 0. */
const rhythmOf = (p: PlanSpec): number =>
  p.asNeeded || p.times.length > 1
    ? 0
    : (p.every ?? (p.byDay && !p.byDay.includes(",") ? 7 : 0));
const prn: PlanSpec = { times: ["09:00"], asNeeded: true };

/** Weighted by how many people have such a medication: one plan first. */
const PLAN_SETS: { name: string; weight: number; sets: PlanSpec[][] }[] = [
  {
    name: "one fixed",
    weight: 22,
    sets: [
      [fixed("08:00")],
      [fixed("08:00", "20:00")],
      [fixed("21:00")],
      [fixed("06:00", "12:00", "18:00", "23:00")],
      [some("MO,WE,FR", "08:00")],
    ],
  },
  {
    name: "one from the last dose",
    weight: 22,
    sets: [
      [from(7, "09:00")],
      [from(1, "08:00")],
      [from(2, "20:00")],
      [from(3, "09:00")],
      [from(14, "08:00")],
    ],
  },
  {
    name: "two fixed",
    weight: 12,
    sets: [
      [fixed("08:00"), fixed("20:00")],
      [fixed("07:00"), fixed("09:00")],
      [fixed("08:00"), some("MO,TH", "09:00")],
      [fixed("08:00"), some("WE", "08:00")],
    ],
  },
  {
    name: "fixed and from the last dose",
    weight: 16,
    sets: [
      [fixed("08:00"), from(7, "09:00")],
      [fixed("21:00"), from(7, "09:00")],
      [fixed("08:00", "20:00"), from(3, "13:00")],
      [fixed("08:00"), from(7, "08:00")],
      [some("MO,WE,FR", "22:00"), from(4, "07:30")],
    ],
  },
  {
    name: "two from the last dose",
    weight: 16,
    sets: [
      [from(7, "08:00"), from(7, "09:00")],
      [from(7, "09:00"), from(7, "20:00")],
      [from(3, "08:00"), from(7, "09:00")],
      [from(1, "08:00"), from(7, "21:00")],
    ],
  },
  {
    name: "three or more",
    weight: 6,
    sets: [
      [fixed("08:00"), from(7, "09:00"), from(3, "20:00")],
      [from(7, "08:00"), from(7, "13:00"), fixed("21:00")],
      [fixed("08:00"), fixed("14:00"), from(7, "09:00")],
    ],
  },
  {
    name: "with as needed",
    weight: 6,
    sets: [
      [from(7, "09:00"), prn],
      [fixed("08:00"), prn],
      [fixed("08:00"), from(7, "09:00"), prn],
    ],
  },
];

const wire = (p: PlanSpec) => ({
  windowStart: p.times[0]!,
  windowEnd: p.times[p.times.length - 1]!,
  timesOfDay: p.times,
  ...(p.every && { rollingIntervalDays: p.every }),
  ...(p.byDay && { rrule: `FREQ=WEEKLY;BYDAY=${p.byDay}` }),
  ...(p.asNeeded && { scheduleType: "PRN" as const }),
  ...(p.units && { unitsPerDose: p.units }),
});

// ── Chains ───────────────────────────────────────────────────────────

const OPS = [
  ["take named", 12],
  ["take", 8],
  ["extra", 4],
  ["skip named", 6],
  ["skip", 4],
  ["take back dated", 6],
  ["batch named", 4],
  ["batch", 3],
  ["same tap again", 4],
  ["tap on the row", 5],
  ["skip on the row", 2],
  ["telegram", 4],
  ["telegram skip", 2],
  ["health copy", 4],
  ["take and undo", 5],
  ["skip and undo", 3],
  ["take early", 4],
  ["take hours early", 7],
  ["second device", 4],
  ["tap again later", 6],
  ["skip early", 2],
  ["card button", 6],
  ["card skip button", 3],
  ["take all due", 3],
  ["web form", 5],
  ["web form from the card", 3],
  ["web form for earlier", 3],
  ["range of past days", 2],
  ["edit time a little", 7],
  ["edit time a lot", 3],
  ["delete", 4],
  ["delete several", 2],
  ["clear the history", 1],
  ["import a list", 2],
  ["reassign", 5],
  ["change time", 4],
  ["change kind", 5],
  ["change weekday", 3],
  ["change rhythm", 0],
  ["change amount", 2],
  ["add plan", 2],
  ["remove plan", 3],
  ["old push tap", 4],
  ["old push skip", 3],
  ["skip an as-needed dose", 4],
  ["pause", 2],
  ["resume", 3],
  ["move zone", 2],
  ["snooze", 3],
  ["nightly pass", 2],
  ["wait", 5],
  ["new interval", 0],
  ["two pictures", 0],
  ["offline queue", 0],
] as const;
/** The last three belong to the quiet chains alone. */
const DRAWN = OPS.length - 3;
/** Apple Health sends its copies to mirrored medications only: more of them. */
const OPS_MIRRORED = OPS.map(
  ([op, weight]) => [op, op === "health copy" ? 24 : weight] as const,
);
type Op = (typeof OPS)[number][0];
type Who = "owner" | "manager" | "adder" | "reader";
interface Step {
  op: Op;
  who: Who;
  minutes: number;
  /** Fixed draws, so that a chain without one of its steps draws the same. */
  a: number;
  b: number;
}
interface Chain {
  seed: number;
  set: string;
  plans: PlanSpec[];
  profile: "own" | "managed";
  mirrored: boolean;
  startHour: number;
  /** The day the chain begins on. */
  startDay: string;
  steps: Step[];
}

function random(seed: number) {
  let s = (seed * 2654435761) >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    s >>>= 0;
    return s / 4294967296;
  };
}
function weighted<T>(items: readonly (readonly [T, number])[], r: number): T {
  let left = r * items.reduce((sum, [, w]) => sum + w, 0);
  for (const [item, w] of items) if ((left -= w) < 0) return item;
  return items[items.length - 1]![0];
}
const pick = <T>(items: readonly T[], r: number): T | undefined =>
  items[Math.min(items.length - 1, Math.floor(r * items.length))];

/** Mostly July; some a few days before the clocks change or the year ends. */
function startDayOf(seed: number): string {
  const next = random(seed ^ 0x5bd1e995);
  const day = weighted(
    [
      [["2026-07-08", 1], 64],
      [["2026-03-26", 4], 14],
      [["2026-10-22", 4], 14],
      [["2026-12-29", 4], 8],
    ] as const,
    next(),
  );
  const date = new Date(`${day[0]}T12:00:00Z`);
  date.setUTCDate(date.getUTCDate() + Math.floor(next() * day[1]));
  return date.toISOString().slice(0, 10);
}

function chainOf(seed: number, only?: string): Chain {
  const next = random(seed);
  const drawn = weighted(
    PLAN_SETS.map((s) => [s, s.weight] as const),
    next(),
  );
  const set = PLAN_SETS.find((s) => s.name === only) ?? drawn;
  const drawnPlans = pick(set.sets, next())!;
  const plans = aroundMidnight(
    seed,
    rareOnes(seed) ?? closeTogether(seed) ?? drawnPlans,
  );
  const profile = next() < 0.12 ? "managed" : "own";
  const mirrored = next() < 0.35;
  const startHour = pick([7, 8, 9, 10, 13, 20, 22], next())!;
  const drawnLength = 2 + Math.floor(next() * 6);
  const length = seed >= BUSY_FROM ? drawnLength + 2 : drawnLength;
  const chain = withPair({
    seed,
    set: set.name,
    plans,
    profile,
    mirrored,
    startHour,
    startDay: startDayOf(seed),
    steps: Array.from({ length }, (_, i) => ({
      op:
        rhythmStep(seed, i) ??
        secondDevice(seed, i) ??
        weighted(mirrored ? OPS_MIRRORED : OPS, next()),
      who: weighted<Who>(
        [
          ["owner", 78],
          ["manager", 9],
          ["adder", 8],
          ["reader", 5],
        ],
        next(),
      ),
      minutes: pick([0, 2, 5, 15, 45, 90, 200, 480, 1440], next())!,
      a: next(),
      b: next(),
    })),
  });
  return seed >= QUIET_FROM ? withQuietDays(chain) : chain;
}
/** One step, a change, two to nine days without an answer, and then one. */
function withQuietDays(chain: Chain): Chain {
  const next = random(chain.seed ^ 0x0a4093822);
  const step = (op: Op, minutes: number): Step => ({
    op,
    who: "owner",
    minutes,
    a: next(),
    b: next(),
  });
  const change = weighted<Op>(
    [
      ["new interval", 60],
      ["change kind", 20],
      ["change time", 12],
      ["change weekday", 8],
    ],
    next(),
  );
  const days = 2 + Math.floor(next() * 8);
  const isNightly = next() < 0.7;
  return {
    ...chain,
    steps: [
      ...chain.steps.slice(0, Math.floor(next() * 2)),
      step(change, pick([30, 180, 720, 1440], next())!),
      ...Array.from({ length: days }, () => [
        step("wait", 1440),
        ...(isNightly ? [step("nightly pass", 1)] : []),
      ]).flat(),
      step(
        weighted<Op>(
          [
            ["two pictures", 50],
            ["offline queue", 40],
            ["take named", 15],
            ["card button", 10],
            ["take", 10],
            ["skip named", 10],
            ["card skip button", 5],
          ],
          next(),
        ),
        5,
      ),
      step("wait", 1440),
      ...chain.steps.slice(1, 3),
    ],
  };
}
/** More of the same dose from two devices. */
const secondDevice = (seed: number, i: number): Op | null =>
  seed >= 70_000 && random((seed * 31 + i) ^ 0x3c6ef372)() < 0.12
    ? "second device"
    : null;

/** From here on half of the plans are due once a week or more rarely. */
const RARE_FROM = 200_000;
/** And from here on all of them, changed several times with takes between. */
const BUSY_FROM = 300_000;
/** And these begin with doses missed, skipped, taken by a wrong name or never. */
const UNCLEAN_FROM = 400_000;
const isUnclean = (seed: number) => seed >= UNCLEAN_FROM;
/** In these a plan is changed and then nobody answers for days. */
const QUIET_FROM = 500_000;
function rareOnes(seed: number): PlanSpec[] | null {
  const next = random(seed ^ 0x6a09e667);
  if (seed >= QUIET_FROM)
    return pick(
      [
        [from(1, "09:00")],
        [from(1, "20:00")],
        [from(2, "12:00")],
        [from(3, "12:00")],
        [from(7, "08:00")],
        [from(14, "08:00")],
        [fixed("08:00")],
        [some("WE", "08:00")],
        [from(1, "09:00"), fixed("20:00")],
        [from(2, "12:00"), fixed("08:00")],
        [from(7, "09:00"), fixed("08:00")],
        [from(1, "09:00"), from(7, "20:00")],
        [from(3, "12:00"), prn],
      ],
      next(),
    )!;
  const share = next();
  if (seed < RARE_FROM || (seed < BUSY_FROM && share >= 0.5)) return null;
  if (isUnclean(seed))
    return pick(
      [
        [from(3, "12:00")],
        [from(7, "08:00")],
        [some("WE", "08:00")],
        [fixed("08:00")],
        [from(2, "12:00"), fixed("00:30")],
        [from(3, "12:00"), fixed("20:00")],
        [from(3, "12:00"), fixed("08:00", "20:00")],
        [from(7, "09:00"), fixed("08:00")],
        [from(2, "12:00"), from(7, "20:00")],
        [from(7, "08:00"), from(14, "20:00")],
        [some("WE", "08:00"), fixed("20:00")],
        [some("WE", "08:00"), from(3, "18:00")],
        [from(3, "12:00"), prn],
      ],
      next(),
    )!;
  return pick(
    [
      [from(7, "09:00")],
      [from(7, "20:00")],
      [from(14, "08:00")],
      [from(10, "12:00")],
      [from(28, "19:00")],
      [some("WE", "08:00")],
      [some("SU", "18:00")],
      [from(7, "09:00"), prn],
      [fixed("08:00"), from(7, "09:00")],
      [from(7, "08:00"), from(14, "20:00")],
      [some("WE", "08:00"), from(7, "18:00")],
    ],
    next(),
  )!;
}
/** And their days and times are changed more often, mostly after a take. */
function rhythmStep(seed: number, i: number): Op | null {
  if (!rareOnes(seed) || isUnclean(seed)) return null;
  const r = random((seed * 37 + i) ^ 0x510e527f)();
  // The dose due at the start is taken first, or the last take is a whole
  // rhythm old at every change.
  if (i === 0) return r < 0.7 ? "take named" : null;
  if (seed >= BUSY_FROM)
    return (
      (
        [
          [0.24, "change rhythm"],
          [0.34, "change kind"],
          [0.42, "change weekday"],
          [0.48, "change time"],
          [0.66, "take named"],
          [0.72, "take"],
          [0.76, "skip named"],
        ] as const
      ).find(([until]) => r < until)?.[1] ?? null
    );
  return r < (i === 1 ? 0.5 : 0.2) ? "change rhythm" : null;
}

/** Some chains have two plans half an hour apart. */
function closeTogether(seed: number): PlanSpec[] | null {
  const next = random(seed ^ 0x1b873593);
  if (seed < 70_000 || next() >= 0.15) return null;
  return pick(
    [
      [fixed("09:00"), fixed("09:30")],
      [from(7, "09:00"), fixed("09:30")],
      [fixed("08:00"), from(3, "08:30")],
      [fixed("09:00", "09:30")],
      [from(7, "09:00"), from(7, "09:20")],
      [some("WE", "08:00"), fixed("08:30")],
    ],
    next(),
  )!;
}

/** One chain in six has its times moved round the clock, close to midnight. */
function aroundMidnight(seed: number, plans: readonly PlanSpec[]): PlanSpec[] {
  const next = random(seed ^ 0x2545f491);
  if (next() >= (seed >= 70_000 ? 1 / 3 : 1 / 6)) return [...plans];
  const shift = pick([930, 945, 990, 210], next())!;
  const moved = (clock: string) => {
    const [h, m] = clock.split(":").map(Number);
    const at = (h! * 60 + m! + shift) % 1440;
    return [Math.floor(at / 60), at % 60]
      .map((n) => String(n).padStart(2, "0"))
      .join(":");
  };
  return plans.map((p) => ({ ...p, times: p.times.map(moved).sort() }));
}

/** With CHAINS_PAIRS every seed holds the next pair of steps, in the middle. */
function withPair(chain: Chain): Chain {
  if (!process.env.CHAINS_PAIRS) return chain;
  const pair = chain.seed % (DRAWN * DRAWN);
  const ops = [OPS[Math.floor(pair / DRAWN)]![0], OPS[pair % DRAWN]![0]];
  const at = Math.floor((chain.steps.length - 1) / 2);
  return {
    ...chain,
    mirrored: chain.mirrored || ops.includes("health copy"),
    steps: chain.steps.map((step, i) =>
      i === at || i === at + 1
        ? { ...step, op: ops[i - at]!, who: "owner" as const }
        : step,
    ),
  };
}

// ── One medication and everything that shows its doses ───────────────

interface Seen {
  /** Open at or before now, by any surface. */
  asked: Set<number>;
  /** Named by a surface though still ahead. */
  coming: number[];
  /** The next dose of the list, when it is still ahead. */
  next: number | null;
  /** The doses the other devices were told are answered. */
  toldAnswered: number[];
  /** What the card of the web app reads for its buttons. */
  card: {
    dose: ResolvedDoseWire | null;
    nextDueAt: string | null;
    lastTakenAt: string | null;
  };
  today: { id: string; at: number; state: string }[];
  /** The counts of the last 30 days on the card. */
  adherence: { taken: number; missed: number } | null;
  text: string;
}
class Broken extends Error {
  constructor(
    readonly rule: string,
    readonly op: string,
    readonly detail: string,
  ) {
    super(`${rule} after "${op}": ${detail}`);
  }
}

const PACK = 1000;

class World {
  private readonly prisma = getPrismaClient();
  tz = "Europe/Berlin";
  now = 0;
  userId = "";
  medicationId = "";
  plans: PlanSpec[];
  paused = false;
  /** No rule about reminders for doses from before this. */
  settledAt = 0;
  /** The doses answered by name, and by which entry. */
  answered = new Map<number, { entry: string; skipped: boolean }>();
  /** Doses that draw nothing on purpose: an imported list. */
  private unstocked = 0;
  /** Drawn by doses of a cleared history, which puts nothing back. */
  private cleared = 0;
  private stepOp: string = "start";
  log: string[] = [];
  /** The steps that did something, for what a run covered. */
  did: string[] = [];
  private people = new Map<
    Who,
    { auth: RouteAuth; headers?: Record<string, string> }
  >();
  private key = 0;
  /** How the last take was sent. */
  private way = "";
  private token: string | null = null;
  /** The token another program records this medication with. */
  private async ingestToken(): Promise<string> {
    if (this.token) return this.token;
    this.token = `hlk_chain${this.medicationId}`;
    await this.prisma.apiToken.create({
      data: {
        userId: this.userId,
        name: "chain",
        tokenHash: hashToken(this.token),
        permissions: [
          "medication:ingest",
          `medication:${this.medicationId}:ingest`,
        ],
      },
    });
    return this.token;
  }
  /** The doses open before the plans last changed: a push still names them. */
  private pushed: number[] = [];
  private pushedBy: Op | null = null;

  /** Later seeds play more: two devices hours apart, plans close together. */
  private get isWide() {
    const { seed } = this.chain;
    return (seed >= 70_000 && seed < 100_000) || seed >= RARE_FROM;
  }
  constructor(readonly chain: Chain) {
    this.plans = chain.plans.map((p) => ({ ...p }));
  }

  local(ms: number): string {
    return new Date(ms)
      .toLocaleString("sv-SE", { timeZone: this.tz })
      .slice(5, 16);
  }
  /** In some chains the last dose before the first step was skipped. */
  private get beginsSkipped(): boolean {
    return this.isWide && random(this.chain.seed ^ 0x7f4a7c15)() < 0.3;
  }
  /** Days before the chain begins: every plan gets its first dose in them. */
  private get before(): number {
    const longest = Math.max(1, ...this.chain.plans.map((p) => p.every ?? 1));
    if (isUnclean(this.chain.seed)) {
      const r = random(this.chain.seed ^ 0x243f6a88)();
      return r < 0.15 ? 28 : (1 + Math.floor(r * 4)) * longest;
    }
    return this.beginsSkipped ? 2 * longest : longest;
  }
  /** The date of a day of the journey; the first one is 1. */
  private dateOf(day: number): string {
    const date = new Date(`${this.chain.startDay}T12:00:00Z`);
    date.setUTCDate(date.getUTCDate() - this.before + day - 1);
    return date.toISOString().slice(0, 10);
  }
  at(day: number, clock: string): number {
    const [year, month, date] = this.dateOf(day).split("-").map(Number);
    const [hour, minute] = clock.split(":").map(Number);
    return +(zonedWallClockToUtc(
      {
        year: year!,
        month: month!,
        day: date!,
        hour: hour!,
        minute: minute!,
      } as Parameters<typeof zonedWallClockToUtc>[0],
      this.tz,
    ) as Date);
  }
  /** A time of the calendar day it is for the person. */
  private today(clock: string, on = this.now): number {
    const [year, month, day] = new Date(on)
      .toLocaleDateString("sv-SE", { timeZone: this.tz })
      .split("-")
      .map(Number);
    const [hour, minute] = clock.split(":").map(Number);
    return +(zonedWallClockToUtc(
      { year, month, day, hour, minute } as Parameters<
        typeof zonedWallClockToUtc
      >[0],
      this.tz,
    ) as Date);
  }
  private clock(ms: number) {
    this.now = ms;
    vi.setSystemTime(ms);
  }
  private dayOf(ms: number): string {
    return this.local(ms).slice(0, 5);
  }

  async open() {
    this.clock(this.at(1, "00:00"));
    const owner = await makeUser({ timezone: this.tz });
    this.userId = owner.id;
    const session = await makeSession(owner);
    this.people.set("owner", { auth: session });
    const guest = async (who: Who, access: "READ" | "WRITE" | "MANAGE") => {
      const other = await makeUser({ timezone: "UTC" });
      await makeGrant(owner, other, { access });
      const auth = await makeSession(other);
      const row = await this.prisma.session.update({
        where: { id: auth.sessionId },
        data: { actingAsUserId: owner.id },
      });
      this.people.set(who, {
        auth,
        headers: {
          "x-healthlog-record-epoch": String(row.recordEpoch),
          "x-healthlog-record-scope": owner.id,
        },
      });
    };
    const needed = new Set(this.chain.steps.map((s) => s.who));
    if (needed.has("manager") || this.chain.profile === "managed")
      await guest("manager", "MANAGE");
    if (needed.has("adder")) await guest("adder", "WRITE");
    if (needed.has("reader")) await guest("reader", "READ");
    if (this.chain.profile === "managed") {
      // Nobody signs in to a managed profile: its guardian does everything.
      await this.prisma.user.update({
        where: { id: owner.id },
        data: { managedProfileAt: new Date() },
      });
      this.people.set("owner", this.people.get("manager")!);
    }
    const medication = await this.prisma.medication.create({
      data: {
        userId: owner.id,
        name: "M",
        dose: "1",
        createdAt: new Date(this.now),
        startsOn: new Date(`${this.dateOf(1)}T00:00:00Z`),
        ...(this.chain.mirrored && {
          externalSource: "APPLE_HEALTH",
          externalId: `mirror-${owner.id}`,
        }),
        schedules: { create: this.plans.map(wire) },
      } as Parameters<
        ReturnType<typeof getPrismaClient>["medication"]["create"]
      >[0]["data"],
    });
    this.medicationId = medication.id;
    const bought = new Date(this.now - 30 * DAY);
    await this.prisma.medicationInventoryItem.create({
      data: {
        userId: owner.id,
        medicationId: medication.id,
        containerType: "BLISTER",
        unitsTotal: PACK,
        unitsRemaining: PACK,
        purchasedAt: bought,
        createdAt: bought,
      },
    });
    // Kept to the plan until the chain begins, so that every plan is settled.
    const first = this.before + 1;
    if (isUnclean(this.chain.seed)) await this.beginUnclean(first);
    for (let day = 1; day < first && !isUnclean(this.chain.seed); day++) {
      for (const plan of this.plans) {
        if (plan.asNeeded) continue;
        if (
          plan.every ? (day - 1) % plan.every !== 0 : day < first - 2 && day > 1
        )
          continue;
        for (const time of plan.times) {
          const slot = this.at(day, time);
          if (
            plan.byDay &&
            !plan.byDay
              .split(",")
              .includes(
                ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
                  new Date(slot).getUTCDay()
                ]!,
              )
          )
            continue;
          this.clock(slot + 3 * MINUTE);
          const isSkipped =
            this.beginsSkipped && day + (plan.every ?? 1) >= first;
          await this.intake("owner", {
            skipped: isSkipped,
            ...(!isSkipped && { takenAt: new Date(this.now).toISOString() }),
            scheduledFor: new Date(slot).toISOString(),
          });
        }
      }
    }
    this.clock(
      this.at(first, `${String(this.chain.startHour).padStart(2, "0")}:10`),
    );
    this.settledAt = this.at(first, "00:00");
    // The days before must not use up the time a sign-in lasts.
    await this.prisma.session.updateMany({
      data: { expiresAt: new Date(this.now + 30 * DAY) },
    });
    this.log.push(`${this.local(this.now)} start`);
  }

  /** What was answered last before the chain began: the slots up to it are over. */
  private readonly behind = new Map<string, number>();
  private async beginUnclean(first: number) {
    const next = random(this.chain.seed ^ 0x452821e6);
    const start = this.at(
      first,
      `${String(this.chain.startHour).padStart(2, "0")}:10`,
    );
    const isLater = next() < 0.35;
    const entries: {
      at: number;
      slot: number;
      plan: PlanSpec;
      kind: string;
    }[] = [];
    const kinds = ["kept", "first missed", "now and then", "never"] as const;
    for (const plan of this.plans) {
      if (plan.asNeeded) continue;
      const kind = pick(kinds, next())!;
      if (kind === "never") continue;
      for (let day = 1; day <= first; day++) {
        for (const time of plan.times) {
          const slot = this.at(day, time);
          const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
            new Date(slot).getUTCDay()
          ]!;
          if (slot + 5 * MINUTE >= start) continue;
          if (plan.every && (day - 1) % plan.every !== 0) continue;
          if (plan.byDay && !plan.byDay.split(",").includes(weekday)) continue;
          const isFirst = day <= (plan.every ?? (plan.byDay ? 7 : 1));
          const r = next();
          if (kind === "first missed" && isFirst) continue;
          if (kind === "now and then" && r < 0.5) continue;
          const isSkip = kind !== "kept" && r > 0.85;
          entries.push({
            at: slot + 3 * MINUTE,
            slot,
            plan,
            kind: isSkip ? "skip" : "take",
          });
        }
      }
    }
    if (next() < 0.25) {
      const plan = this.plans[0]!;
      const slot = this.at(1, "05:10");
      if (!this.plans.some((p) => p.times.includes("05:10")))
        entries.push({ at: slot, slot, plan, kind: "extra" });
    }
    entries.sort((a, b) => a.at - b.at);
    if (isLater)
      await this.prisma.medication.update({
        where: { id: this.medicationId },
        data: { createdAt: new Date(start) },
      });
    for (const { at, slot, plan, kind } of entries) {
      this.clock(isLater ? start - MINUTE : at);
      // Weeks without an entry must not use up the time a sign-in lasts.
      await this.prisma.session.updateMany({
        data: { expiresAt: new Date(start + 30 * DAY) },
      });
      const way = pick(
        ["page", "page, no name", "phone", "phone, no name"],
        next(),
      )!;
      const body = {
        skipped: kind === "skip",
        ...(kind !== "skip" && { takenAt: new Date(at).toISOString() }),
        ...((kind === "skip" ||
          (!way.endsWith("no name") && kind === "take")) && {
          scheduledFor: new Date(slot).toISOString(),
        }),
        ...(kind === "extra" && { extraDose: true }),
      };
      let status: number;
      // A guardian has no list of takes to send.
      const isPage = way.startsWith("page") || this.chain.profile === "managed";
      if (isPage || kind !== "take") {
        status = (await this.intake("owner", body)).status;
      } else {
        const r = await this.call("owner", bulkPOST, {
          method: "POST",
          route: "/api/medications/intake/bulk",
          body: {
            entries: [
              {
                medicationId: this.medicationId,
                idempotencyKey: `begin-${this.chain.seed}-${++this.key}`,
                ...body,
              },
            ],
          },
        });
        const entry = (
          r.data?.entries as { status: string }[] | undefined
        )?.[0];
        status = entry?.status === "skipped" ? 422 : r.status;
      }
      this.log.push(
        `${this.local(at)} ${kind} by ${way}${isLater ? ", entered later" : ""}, the dose of ${this.local(slot)} -> ${status}`,
      );
      if (status >= 300)
        throw new Broken(
          "begin",
          "begin",
          `${kind} by ${way} of ${this.local(slot)} was refused (${status})`,
        );
      // A skip answers the earliest open dose, whatever date the list names.
      const line = plan.times.join();
      const due = this.behind.has(line)
        ? this.behind.get(line)! + (plan.every ?? 0) * DAY
        : this.at(1, plan.times[0]!);
      const isInTurn = !plan.every || Math.abs(slot - due) < 0.4 * DAY;
      if (kind === "take" || (kind === "skip" && isInTurn))
        this.behind.set(line, slot);
    }
  }
  /** Of a plan left as it was, no dose from before its last answer is open. */
  private checkBehind(seen: Seen, op: string) {
    for (const plan of this.plans) {
      const last = this.behind.get(plan.times.join());
      if (last === undefined || plan.asNeeded) continue;
      const end = plan.every ? last + (plan.every - 0.6) * DAY : last;
      const named = [...seen.asked, ...(seen.next ? [seen.next] : [])];
      const old = named.find(
        (slot) =>
          plan.times.includes(this.local(slot).slice(6)) &&
          slot <= end &&
          !this.isAroundMove(slot),
      );
      if (old !== undefined)
        throw new Broken(
          "behind",
          op,
          `${this.local(old)} is asked for, and ${this.local(last)} was answered: ${seen.text}`,
        );
    }
  }

  /** The doses on record, as the last lines of a stop. */
  async stored() {
    const rows = await this.prisma.medicationIntakeEvent.findMany({
      where: { medicationId: this.medicationId, deletedAt: null },
      orderBy: { scheduledFor: "asc" },
    });
    return rows
      .slice(-14)
      .map(
        (r) =>
          `on record ${this.local(+r.scheduledFor)}: ${r.takenAt ? `taken ${this.local(+r.takenAt)}` : r.skipped ? "skipped" : "open"}${r.autoMissed ? " missed" : ""} ${r.attributionSource}`,
      );
  }

  async close() {
    await this.prisma.medication.updateMany({
      where: { id: this.medicationId },
      data: { active: false },
    });
  }

  private async call(
    who: Who,
    handler: unknown,
    options: Record<string, unknown>,
  ) {
    const person = this.people.get(who)!;
    const result = (await callRoute(
      handler as Parameters<typeof callRoute>[0],
      { ...options, auth: person.auth, headers: person.headers } as Parameters<
        typeof callRoute
      >[1],
    )) as {
      status: number;
      data: Record<string, unknown> | null;
      error: string | null;
    };
    return result;
  }
  private intake(who: Who, body: Record<string, unknown>) {
    return this.call(who, intakePOST, {
      method: "POST",
      route: "/api/medications/{id}/intake",
      params: { id: this.medicationId },
      body,
    });
  }

  async look(): Promise<Seen> {
    // The writes before this look have told the other devices by now.
    await new Promise((done) => setImmediate(done));
    await told.last;
    await this.checkStock();
    const lastSaid = new Map<number, string>();
    for (const { slot, outcome } of told.events.splice(0)) {
      if (slot !== null) lastSaid.set(slot, outcome);
    }
    const toldAnswered = [...lastSaid]
      .filter(([, outcome]) => outcome !== "reopened")
      .map(([slot]) => slot);
    const today = (
      (await readTodayIntakes({
        userId: this.userId,
        userTz: this.tz,
      } as Parameters<typeof readTodayIntakes>[0])) as unknown as Record<
        string,
        unknown
      >[]
    ).map((r) => ({
      id: String(r.id),
      at: +new Date((r.scheduledAt ?? r.scheduledFor) as string),
      state: String(r.state ?? r.status),
    }));
    // A row the ledger knows no dose for is offered all the same.
    // Known since long before: a zone move leaves rows of the old zone.
    const ghost = today.find(
      (r) => r.state === "pending" && !this.isAroundMove(r.at),
    );
    if (ghost && !this.paused)
      throw new Broken(
        "ghost",
        "look",
        `Today offers ${this.local(ghost.at)}, which is no open dose: ${today.map((r) => `${this.local(r.at).slice(6)} ${r.state}`).join(", ")}`,
      );
    const list = await this.call("owner", listGET, {
      method: "GET",
      route: "/api/medications",
    });
    const items = (
      Array.isArray(list.data)
        ? list.data
        : ((list.data?.medications ?? list.data?.items ?? []) as unknown[])
    ) as Record<string, unknown>[];
    const mine = items.find((m) => m.id === this.medicationId);
    const listed = mine?.nextDueAt ? +new Date(mine.nextDueAt as string) : null;
    const card = await this.call("owner", cardGET, {
      method: "GET",
      route: "/api/medications/{id}/compliance",
      params: { id: this.medicationId },
    });
    const current = (
      card.data?.complianceDisplay as
        { currentDose?: Record<string, unknown> } | undefined
    )?.currentDose;
    const state = current ? String(current.state ?? current.status) : "";
    const carded = current?.targetAt
      ? +new Date(current.targetAt as string)
      : null;
    await (handleReminderCheck as (jobs: unknown[]) => Promise<unknown>)([]);
    const asked = new Set<number>();
    for (const r of today)
      if (["due", "overdue"].includes(r.state) && r.at <= this.now)
        asked.add(r.at);
    if (listed !== null && listed <= this.now && !this.paused)
      asked.add(listed);
    if (
      carded !== null &&
      carded <= this.now &&
      ["due", "overdue"].includes(state) &&
      !this.paused
    )
      asked.add(carded);
    const coming = [
      ...new Set(
        [
          listed,
          ...today
            .filter((r) => ["upcoming", "due", "pending"].includes(r.state))
            .map((r) => r.at),
        ].filter(
          (x): x is number =>
            x !== null && x > this.now && x <= this.now + 6 * HOUR,
        ),
      ),
    ].sort((x, y) => x - y);
    return {
      asked,
      coming,
      next: listed !== null && listed > this.now ? listed : null,
      toldAnswered,
      card: {
        dose: (current as unknown as ResolvedDoseWire) ?? null,
        nextDueAt: (mine?.nextDueAt as string) ?? null,
        lastTakenAt: (mine?.lastTakenAt as string) ?? null,
      },
      today,
      adherence:
        (card.data?.compliance30 as
          { taken: number; missed: number } | undefined) ?? null,
      text: `list ${listed === null ? "-" : this.local(listed)}, card ${carded === null ? "-" : `${this.local(carded)} ${state}`}, today ${today.map((r) => `${this.local(r.at).slice(6)} ${r.state}`).join(", ") || "-"}`,
    };
  }

  /** What is gone from the pack is what the doses on record took, no more. */
  private async checkStock() {
    const pack = await this.prisma.medicationInventoryItem.findFirstOrThrow({
      where: { medicationId: this.medicationId },
    });
    const rows = await this.prisma.medicationIntakeEvent.findMany({
      where: { medicationId: this.medicationId, deletedAt: null },
    });
    const drawnBy = (row: (typeof rows)[number]) =>
      ((row.inventoryConsumption ?? []) as { units: number }[]).reduce(
        (sum, entry) => sum + entry.units,
        0,
      );
    const gone = PACK - this.cleared - Number(pack.unitsRemaining);
    const taken = rows.filter((r) => r.takenAt && !r.skipped);
    const drawn = taken.reduce((sum, r) => sum + drawnBy(r), 0);
    const without = taken.filter((r) => drawnBy(r) === 0);
    if (Math.abs(gone - drawn) > 0.001 || without.length > this.unstocked)
      throw new Broken(
        "stock",
        this.stepOp,
        `${gone} gone from the pack, ${taken.length} doses on record took ${drawn}, without any: ${this.names(without.map((r) => +r.takenAt!))}`,
      );
  }

  private entries() {
    return this.prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: this.medicationId,
        deletedAt: null,
        OR: [{ takenAt: { not: null } }, { skipped: true }],
        updatedAt: { gte: new Date(this.settledAt - DAY) },
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    });
  }
  private names(slots: Iterable<number>) {
    return (
      [...slots]
        .sort((x, y) => x - y)
        .map((s) => this.local(s))
        .join(", ") || "nothing"
    );
  }
  /** A plan counted from the last dose may stand on the same slot again. */
  private async releaseRolling() {
    const rows = await this.entries();
    for (const slot of [...this.answered.keys()]) {
      for (const p of this.plans) {
        if (!p.every || !p.times.includes(this.local(slot).slice(6))) continue;
        if (
          rows.some(
            (r) =>
              r.takenAt &&
              this.dayOf(+r.takenAt + p.every! * DAY) === this.dayOf(slot),
          )
        )
          this.answered.delete(slot);
      }
    }
  }

  private checkNamed(seen: Seen, op: string) {
    for (const slot of seen.toldAnswered) {
      // An undone dose older than 36 hours is not announced any more.
      if (slot < this.now - 1.5 * DAY || this.isAroundMove(slot)) continue;
      // The list names a fixed dose answered days ahead as the next one.
      const isNext =
        seen.next === slot &&
        (this.isRolling(slot) || slot <= this.now + 2 * DAY);
      if (seen.asked.has(slot) || isNext) {
        throw new Broken(
          "push",
          op,
          `the other devices are told ${this.local(slot)} is answered, and it is open: ${seen.text}`,
        );
      }
    }
    for (const slot of this.answered.keys()) {
      if (seen.asked.has(slot))
        throw new Broken(
          "named",
          op,
          `${this.local(slot)} was answered and is asked for: ${seen.text}`,
        );
    }
  }
  private checkReminder(seen: Seen, op: string) {
    if (this.paused) return;
    for (const slot of seen.asked) {
      if (
        slot < this.settledAt ||
        this.isAroundMove(slot) ||
        (this.dayOf(slot) !== this.dayOf(this.now) &&
          this.now - slot > 6 * HOUR)
      )
        continue;
      const wasReminded = sentTo.calls.some(
        (c) => c.med === this.medicationId && c.at === slot,
      );
      const isHeld = this.heldUntil > this.now;
      if (!wasReminded && !isHeld)
        throw new Broken(
          "reminder",
          op,
          `${this.local(slot)} is asked for and nobody was reminded: ${seen.text}`,
        );
    }
    this.checkRepeats(seen, op);
  }
  /** An overdue dose of a plan counted from the last one: once per rhythm. */
  private checkRepeats(seen: Seen, op: string) {
    for (const slot of seen.asked) {
      const clock = this.local(slot).slice(6);
      const plan = this.plans.find((p) => p.every && p.times.includes(clock));
      if (!plan || this.isFixed(slot) || this.isAroundMove(slot)) continue;
      const rhythm = plan.every! * DAY;
      const rounds = Math.floor((this.now - slot - HOUR) / rhythm);
      if (rounds < 1) continue;
      const since = slot + rounds * rhythm - HOUR;
      if (this.settledAt > since || this.heldUntil > since) continue;
      const told = sentTo.calls.filter(
        (c) =>
          c.med === this.medicationId &&
          c.at === slot &&
          c.when >= slot + rhythm - HOUR,
      );
      if (told.length > rounds + 1)
        throw new Broken(
          "repeats",
          op,
          `${this.local(slot)} was reminded of ${told.length} times in ${rounds} rounds: ${seen.text}`,
        );
      if (this.now - since <= 4 * HOUR && !told.some((c) => c.when >= since))
        throw new Broken(
          "repeats",
          op,
          `${this.local(slot)} is overdue for ${rounds} rounds and nobody is reminded again: ${seen.text}`,
        );
    }
  }
  heldUntil = 0;
  /** The doses answered at the last look, and its time. */
  private wasAnswered = new Set<number>();
  private lookedAt = 0;
  /** A dose around a move may be asked for in both zones: a known limit. */
  private movedAt = -Infinity;
  private isAroundMove(slot: number): boolean {
    return Math.abs(slot - this.movedAt) <= 1.5 * DAY;
  }

  /** When the worker ran while nobody looked. */
  private ticks: number[] = [];
  /** Every dose ever seen answered: nothing is claimed about it later. */
  private everAnswered = new Set<number>();
  /**
   * A daily dose nobody answered was announced, was called missed when its
   * window closed, and stands in the history. Yesterday evening's stays quiet
   * overnight when it was overdue before midnight; one overdue only after
   * midnight does not.
   */
  private async checkMissed(
    past: {
      ms: number;
      kind: string;
      state: string | null;
      intake: { scheduledFor: string } | null;
    }[],
    bad: (surface: string, detail: string) => void,
  ) {
    const daily = this.plans.filter((p) => !p.every && !p.byDay && !p.asNeeded);
    const hours = this.plans.flatMap((p) => p.times);
    for (const clock of daily.flatMap((p) => p.times)) {
      if (hours.filter((h) => h === clock).length > 1) continue;
      for (const back of [0, 1, 2]) {
        const key = userDayKey(new Date(this.now - back * DAY), this.tz);
        const [year, month, date] = key.split("-").map(Number);
        const [hour, minute] = clock.split(":").map(Number);
        const slot = +(zonedWallClockToUtc(
          {
            year: year!,
            month: month!,
            day: date!,
            hour: hour!,
            minute: minute!,
          },
          this.tz,
        ) as Date);
        const end = slot + 4 * HOUR;
        if (
          slot < this.settledAt ||
          this.isAroundMove(slot) ||
          this.heldUntil > slot ||
          this.everAnswered.has(slot) ||
          this.answered.has(slot) ||
          this.now < end + 10 * MINUTE ||
          !this.ticks.some((t) => t > slot && t < slot + HOUR) ||
          !this.ticks.some((t) => t > end && t < end + 15 * MINUTE)
        )
          continue;
        const row = past.find(
          (r) =>
            r.ms === slot ||
            (r.intake && +new Date(r.intake.scheduledFor) === slot),
        );
        if (!row) bad("missed", `${this.local(slot)} is in no history`);
        if (row?.state !== "missed") continue;
        const told = sentTo.calls.filter(
          (c) => c.med === this.medicationId && c.at === slot,
        );
        if (!told.some((c) => c.when < end))
          bad("missed", `${this.local(slot)} was never reminded of`);
        const isQuiet =
          this.dayOf(slot + HOUR - 1) === this.dayOf(slot) &&
          this.dayOf(slot + HOUR) === this.dayOf(slot) &&
          this.dayOf(end) !== this.dayOf(slot);
        if (isQuiet) continue;
        if (!told.some((c) => c.phase === "RED"))
          bad("missed", `${this.local(slot)} was never called missed`);
        const stored = await this.prisma.medicationIntakeEvent.count({
          where: {
            medicationId: this.medicationId,
            scheduledFor: new Date(slot),
          },
        });
        if (stored === 0)
          bad("missed", `${this.local(slot)} has no entry as missed`);
      }
    }
  }

  /** The reminder worker also runs while nobody looks: at every dose, when it
   * is overdue and when its window has closed. */
  private async remindUntil(end: number) {
    const ticks = new Set<number>();
    const clocks = this.plans.flatMap((p) => (p.asNeeded ? [] : p.times));
    const from = this.now;
    const first = Math.max(this.now, end - 1.4 * DAY) - 4 * HOUR;
    const quarter = 15 * MINUTE;
    for (let at = Math.ceil(first / quarter) * quarter; at < end; at += quarter)
      if (clocks.includes(this.local(at).slice(6)))
        for (const after of [5, 65, 245]) ticks.add(at + after * MINUTE);
    for (const at of [...ticks].sort((x, y) => x - y)) {
      if (at >= end) break;
      if (at <= from) continue;
      this.ticks.push(at);
      this.clock(at);
      await (handleReminderCheck as (jobs: unknown[]) => Promise<unknown>)([]);
    }
    this.clock(end);
  }

  /** The last take of a rare plan before its days were changed. */
  private rest: {
    id: string;
    takenAt: number;
    clock: string;
    rhythm: number;
    /** A fixed weekday the plan had before as well. */
    kept: string | null;
  } | null = null;
  private oftenUntil = 0;
  private readonly linesAt = new Map<string, Set<number>>();
  private async restAfterChange(was: PlanSpec, is: PlanSpec, asked: number[]) {
    this.rest = null;
    if (rhythmOf(was) < 7) this.oftenUntil = this.now;
    this.plans.forEach((p, i) => {
      for (const clock of p.times)
        this.linesAt.set(clock, (this.linesAt.get(clock) ?? new Set()).add(i));
    });
    // A dose still open goes over to the new plan, whenever the last take was.
    if (asked.some((x) => was.times.includes(this.local(x).slice(6)))) return;
    // Counted every three to six days before, half of that is what is left out.
    const every = was.every ?? 0;
    const rhythm =
      rhythmOf(is) < 7
        ? 0
        : rhythmOf(was) >= 7
          ? rhythmOf(is)
          : every >= 3
            ? every
            : 0;
    if (rhythm === 0) return;
    // Another plan at that time of day: its dose stands there too.
    if (this.plans.some((p) => p !== was && p.times.includes(is.times[0]!)))
      return;
    // Or it stood there once: those rows are not of this plan.
    const line = this.plans.indexOf(was);
    if (
      was.times.some((clock) =>
        [...(this.linesAt.get(clock) ?? [])].some((i) => i !== line),
      )
    )
      return;
    const planned = this.plans.filter((p) => !p.asNeeded).length;
    const rows = await this.prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: this.medicationId,
        deletedAt: null,
        takenAt: { not: null },
      },
    });
    const last = rows
      .filter((r) => {
        if (!r.takenAt || r.skipped || +r.takenAt > this.now) return false;
        const isOnItsOwn = +r.takenAt === +r.scheduledFor;
        return (
          was.times.includes(this.local(+r.scheduledFor).slice(6)) ||
          (planned === 1 &&
            !!was.every &&
            !(isOnItsOwn && r.attributionSource === "USER_PIN"))
        );
      })
      .sort((a, b) => +b.takenAt! - +a.takenAt!)[0];
    // Taken while the plan was due every few days: that rhythm counts.
    if (!last || +last.takenAt! < this.oftenUntil) return;
    this.rest = {
      id: last.id,
      takenAt: +last.takenAt!,
      clock: is.times[0]!,
      rhythm,
      kept: was.byDay && !was.every ? was.byDay : null,
    };
  }
  /**
   * After its days or its time were changed, a plan of once a week or more
   * rarely asks for no dose closer to the last take than half its rhythm, in
   * whole calendar days. A weekday it had before stays.
   */
  private async checkRest(seen: Seen, op: string) {
    if (!this.rest || this.paused) return;
    const { id, takenAt, clock, rhythm, kept } = this.rest;
    const row = await this.prisma.medicationIntakeEvent.findFirst({
      where: { id, deletedAt: null },
    });
    if (+(row?.takenAt ?? 0) !== takenAt || row!.skipped) {
      this.rest = null;
      return;
    }
    const noon = (ms: number) =>
      Date.parse(
        `${new Date(ms).toLocaleDateString("sv-SE", { timeZone: this.tz })}T12:00:00Z`,
      );
    const named = [
      ...seen.asked,
      ...seen.coming,
      ...(seen.next ? [seen.next] : []),
    ];
    for (const slot of named) {
      const apart = (noon(slot) - noon(takenAt)) / DAY;
      const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
        new Date(noon(slot)).getUTCDay()
      ];
      if (
        this.local(slot).slice(6) === clock &&
        slot > takenAt &&
        apart * 2 < rhythm &&
        weekday !== kept
      )
        throw new Broken(
          "too soon",
          op,
          `taken ${this.local(takenAt)}, and ${this.local(slot)} is asked for ${apart} days later, half of ${rhythm} days is the least: ${seen.text}`,
        );
    }
  }

  async step(step: Step): Promise<void> {
    await this.play(step);
    await this.checkSurfaces(step.op);
  }
  /** Half a rhythm further on, a day at a time, for a dose asked too soon. */
  async runOut(): Promise<void> {
    if (!this.rest || this.paused) return;
    const { takenAt, clock, rhythm } = this.rest;
    for (let day = 0; day * 2 < rhythm && this.rest; day++) {
      const due = this.today(clock, takenAt + day * DAY) + 5 * MINUTE;
      if (due <= this.now) continue;
      this.clock(due);
      await this.checkRest(await this.look(), "days later");
    }
  }
  /**
   * Every other place a person reads the day, against Today: the dashboard
   * (web, widget, watch), the badge, the history, adherence, the lock screen,
   * the schedule the tools interface reads, and the reminder.
   */
  private async checkSurfaces(op: string) {
    const sentBefore = sentTo.calls.length;
    const seen = await this.look();
    if (this.paused) return;
    await this.checkRest(seen, op);
    const bad = (surface: string, detail: string) => {
      throw new Broken(`surface ${surface}`, op, `${detail}: ${seen.text}`);
    };
    const names = (list: Iterable<number>) =>
      [...list].map((x) => this.local(x)).join(", ") || "-";
    const differ = (a: Iterable<number>, b: Iterable<number>) => {
      const [x, y] = [new Set(a), new Set(b)];
      return [...x].some((v) => !y.has(v)) || [...y].some((v) => !x.has(v));
    };
    const isDone = (state: string) => ["taken", "skipped"].includes(state);
    // Known and older than mixed plans: the badge leaves out the
    // one open dose a plan counts from its last dose.
    const counted = this.plans.filter((p) => p.every).length;
    const openToday = seen.today
      .filter((r) => !isDone(r.state))
      .map((r) => r.at);
    const dueToday = seen.today
      .filter((r) => ["due", "overdue"].includes(r.state))
      .map((r) => r.at);
    const listed = seen.card.nextDueAt ? +new Date(seen.card.nextDueAt) : null;

    const shown = seen.card.dose as {
      state?: string;
      targetAt?: string;
    } | null;
    const carded = shown?.targetAt ? +new Date(shown.targetAt) : null;
    if (carded !== null && shown?.state) {
      // The card may still name the dose just answered, the list never does.
      if (isDone(shown.state) && carded === listed)
        bad("card", `${shown.state} there, next dose in the list`);
      if (["due", "overdue"].includes(shown.state) && carded !== listed)
        bad("card", `${this.local(carded)} ${shown.state}, the list differs`);
    }

    // One builder behind the web dashboard, the widget and the watch.
    const meds = await buildMedsTodayBlock(
      this.prisma,
      this.userId,
      this.tz,
      new Date(this.now),
    );
    const planned = (meds.scheduledTodayAt ?? []).map((x) => +new Date(x));
    const done = new Set(
      seen.today.filter((r) => isDone(r.state)).map((r) => r.at),
    );
    if (
      differ(
        planned.filter((x) => !done.has(x)),
        openToday,
      )
    )
      bad(
        "dashboard",
        `open there ${names(planned.filter((x) => !done.has(x)))}`,
      );
    if (
      meds.scheduledToday - meds.takenToday - meds.skippedToday !==
      openToday.length
    )
      bad(
        "dashboard",
        `${meds.takenToday} taken and ${meds.skippedToday} skipped of ${meds.scheduledToday}`,
      );
    const due = (meds.dueCandidates ?? []).find(
      (x) => x.medicationId === this.medicationId,
    );
    if ((due ? +new Date(due.dueAt) : null) !== listed)
      bad(
        "dashboard",
        `next dose ${due ? this.local(+new Date(due.dueAt)) : "-"}`,
      );

    const counts = await this.call("owner", countsGET, {
      method: "GET",
      route: "/api/nav/counts",
    });
    const badge = Number(counts.data?.dosesDue ?? -1);
    const isHeld = this.heldUntil > this.now;
    const dueCount = new Set(dueToday).size;
    if (!isHeld && (badge > dueCount || badge < dueCount - counted))
      bad("badge", `it says ${badge}`);

    const day = localDayWindow(
      userDayKey(new Date(this.now), this.tz),
      this.tz,
    )!;
    const history = await this.call("owner", historyGET, {
      method: "GET",
      route: "/api/medications/{id}/dose-history",
      params: { id: this.medicationId },
      query: {
        from: new Date(this.now - 30 * DAY).toISOString(),
        to: new Date(+day.dayEnd + 8 * DAY).toISOString(),
      },
    });
    const past = (
      (history.data?.rows ?? []) as {
        kind: string;
        at: string;
        status: string;
        state: string | null;
        intake: { id: string | null; scheduledFor: string } | null;
      }[]
    ).map((r) => ({ ...r, ms: +new Date(r.at) }));
    for (const row of past.filter((r) => r.kind === "slot" && r.state)) {
      if (this.dayOf(row.ms) !== this.dayOf(this.now)) continue;
      // A late take of another day's dose is filed under the hour it was taken.
      if (
        row.state === "taken" &&
        row.intake &&
        this.dayOf(+new Date(row.intake.scheduledFor)) !== this.dayOf(this.now)
      )
        continue;
      const shown = seen.today.find(
        (r) => r.id === row.intake?.id || r.at === row.ms,
      );
      // Plans due in the same minute are one dose, with a row for each.
      const isSaid = past.some(
        (r) => r.ms === row.ms && r.state === shown?.state,
      );
      // A dose missed on a plan that is gone stays in the history alone.
      const isGone =
        !shown &&
        row.state === "missed" &&
        !this.plans.some(
          (p) => !p.asNeeded && p.times.includes(this.local(row.ms).slice(6)),
        );
      const isShared =
        this.plans.filter((p) => p.times.includes(this.local(row.ms).slice(6)))
          .length > 1;
      if (shown?.state !== row.state && !isSaid && !isGone && !isShared)
        bad(
          "history",
          `${this.local(row.ms)} ${row.state} there, ${shown?.state ?? "nothing"} here`,
        );
    }
    const absent = seen.today.filter(
      (r) =>
        !isDone(r.state) &&
        r.at <= this.now &&
        // After a zone move Today keeps the old zone's row for the day.
        !(r.state === "pending" && this.isAroundMove(r.at)) &&
        !past.some((x) => x.ms === r.at && x.state === r.state) &&
        // Two plans due in the same minute: one missed, the other open.
        !(
          past.some((x) => x.ms === r.at) &&
          this.plans.filter((p) => p.times.includes(this.local(r.at).slice(6)))
            .length > 1
        ),
    );
    // Beside another plan that dose stands there too; alone it never did.
    if (absent.length > (this.plans.length === 1 ? counted : 0))
      bad(
        "history",
        `${names(absent.map((r) => r.at))} is not in it, there ${past
          .filter((x) => absent.some((r) => r.at === x.ms))
          .map((x) => x.state)
          .join("/")}`,
      );

    const missedThere = past.filter(
      (r) =>
        r.kind === "slot" &&
        // Counted as missed, and called overdue while a take still counts.
        (r.state === "missed" ||
          (r.state === "overdue" && r.status === "missed")),
    ).length;
    if (seen.adherence && seen.adherence.missed !== missedThere)
      bad(
        "adherence",
        `${seen.adherence.missed} missed, the history says ${missedThere}`,
      );
    // A dose taken ahead of its time counts from the day it was taken.
    const takes = past.filter((r) => r.kind === "slot" && r.state === "taken");
    const [least, most] = [
      takes.filter((r) => r.ms <= this.now).length,
      takes.length,
    ];
    if (
      seen.adherence &&
      (seen.adherence.taken < least || seen.adherence.taken > most)
    )
      bad(
        "adherence",
        `${seen.adherence.taken} taken, the history says ${most}`,
      );

    const active = (await openActivityDoses(this.userId, new Date(this.now)))
      .map(
        (d) =>
          +(d as unknown as { resolved: { slotInstant: Date } }).resolved
            .slotInstant,
      )
      .filter((x) => x <= this.now);
    const fresh = dueToday.filter((x) => this.now - x <= 2 * HOUR);
    // Also yesterday evening's dose after midnight, while it can be taken.
    const isOpenThere = (at: number) =>
      past.some((r) => r.ms === at && ["due", "overdue"].includes(r.state!));
    if (active.some((x) => !seen.asked.has(x) && !isOpenThere(x)))
      bad("lock screen", `it shows ${names(active)}`);
    if (fresh.some((x) => x <= this.now && !active.includes(x)))
      bad("lock screen", `it shows ${names(active)} only`);

    const told = (await getMedicationScheduleTool.run({
      userId: this.userId,
    } as Parameters<typeof getMedicationScheduleTool.run>[0])) as {
      medications?: {
        id: string;
        nextDueAt: string | null;
        doseState: string | null;
      }[];
    };
    const spoken = told.medications?.find(
      (m) => m.id === `med:${this.medicationId}`,
    );
    if ((spoken?.nextDueAt ? +new Date(spoken.nextDueAt) : null) !== listed)
      bad("assistant", `next dose ${spoken?.nextDueAt ?? "-"}`);

    for (const c of sentTo.calls.slice(sentBefore))
      if (c.med === this.medicationId && !seen.asked.has(c.at))
        bad("reminder", `reminded of ${this.local(c.at)}`);
    // And every message since the last look, for a dose answered all along.
    const answered = new Set(
      past
        .filter((r) => r.kind === "slot" && isDone(r.state!))
        // A late take stands under its own hour, the dose is another one.
        .map((r) => (r.intake ? +new Date(r.intake.scheduledFor) : r.ms)),
    );
    for (const c of sentTo.calls)
      if (
        c.med === this.medicationId &&
        c.when > this.lookedAt &&
        answered.has(c.at) &&
        !this.isAroundMove(c.when) &&
        this.wasAnswered.has(c.at)
      )
        bad(
          "reminder",
          `reminded of ${this.local(c.at)} at ${this.local(c.when)}, answered before`,
        );
    for (const x of answered) this.everAnswered.add(x);
    for (const x of done) this.everAnswered.add(x);
    await this.checkMissed(past, bad);
    this.wasAnswered = answered;
    this.lookedAt = this.now;
  }
  /** The dates one open dose of a single counted plan was offered under. */
  private offered: number[] = [];
  /** What a phone that lost its connection before the change still shows. */
  private picture: { first: number; days: number } | null = null;
  private openDate: number | null = null;
  private checkOneDate(seen: Seen, op: string) {
    const plan = this.plans.length === 1 && this.plans[0]!.every;
    const asked = [...seen.asked].filter((x) => x <= this.now);
    // What was done just before: an answer ends the dose, a change does not.
    const isWaiting = ["wait", "nightly pass"].includes(this.stepOp);
    if (!isWaiting && !/change|interval/.test(this.stepOp)) this.offered = [];
    if (!plan || this.paused || this.movedAt > -Infinity) {
      this.offered = [];
      this.openDate = null;
      return;
    }
    if (asked.length > 1)
      throw new Broken(
        "one date",
        op,
        `one dose is open under ${this.names(asked)}: ${seen.text}`,
      );
    const at = asked[0] ?? null;
    if (isWaiting && this.openDate !== null && at !== this.openDate)
      throw new Broken(
        "one date",
        op,
        `the open dose of ${this.local(this.openDate)} is now ${at === null ? "gone" : this.local(at)}: ${seen.text}`,
      );
    this.openDate = at;
    if (at === null) this.offered = [];
    else if (!this.offered.includes(at)) this.offered.push(at);
  }
  private async play(step: Step): Promise<void> {
    // At once is a second later: no two taps share their millisecond.
    await this.remindUntil(this.now + (step.minutes * MINUTE || 1000));
    let before = await this.look();
    this.checkNamed(before, `${step.op === "wait" ? "wait" : "time"}`);
    if (this.chain.seed >= QUIET_FROM) this.checkOneDate(before, step.op);
    this.checkBehind(before, "time");
    // An entry taken back or a plan changed: what was over can be open again.
    if (
      /change|interval|remove|add plan|edit|delete|undo|clear|reassign|import|zone|extra|early/.test(
        step.op,
      )
    )
      this.behind.clear();
    this.checkReminder(before, "time");
    const asked = [...before.asked].sort((x, y) => x - y);
    const target = pick(asked, step.a) ?? before.coming[0];
    const rows = await this.entries();
    const answers = await this.prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: this.medicationId,
        deletedAt: null,
        OR: [{ takenAt: { not: null } }, { skipped: true }],
      },
      select: { id: true, scheduledFor: true, skipped: true },
    });
    const skips = answers.filter((x) => x.skipped);
    const old = new Set(rows.map((r) => r.id));
    const last = pick(rows, step.b < 0.6 ? 0 : step.b);
    const iso = (ms: number) => new Date(ms).toISOString();
    let hasSaid = false;
    const say = (text: string) => {
      if (!hasSaid) this.did.push(`${step.who}|${step.op}`);
      hasSaid = true;
      this.log.push(
        `${this.local(this.now)} ${step.who === "owner" ? "" : `${step.who}: `}${step.op} ${text}`,
      );
    };
    let key = `chain-${this.chain.seed}-${++this.key}`;
    const { op, who } = step;
    this.stepOp = op;
    this.way = "";

    if (
      this.chain.seed >= QUIET_FROM &&
      !this.picture &&
      /^(new interval|change)/.test(op)
    ) {
      const plan = this.plans[Math.floor(step.a * this.plans.length)]!;
      const first = [...before.asked, ...before.coming]
        .sort((x, y) => x - y)
        .find((x) => plan.times.includes(this.local(x).slice(6)));
      if (!plan.asNeeded && first !== undefined)
        this.picture = { first, days: plan.every ?? (plan.byDay ? 7 : 1) };
    }

    let result: {
      status: number;
      id: string | null;
      already: boolean;
      error: string | null;
    } | null = null;
    const answerOf = (r: {
      status: number;
      data: Record<string, unknown> | null;
      error: string | null;
    }) => ({
      status: r.status,
      id: (r.data?.id as string) ?? null,
      already: r.data?.alreadyTaken === true,
      error: r.error,
    });
    const post = async (body: Record<string, unknown>) =>
      answerOf(await this.intake(who, body));
    const batch = async (entry: Record<string, unknown>) => {
      const r = await this.call(who, bulkPOST, {
        method: "POST",
        route: "/api/medications/intake/bulk",
        body: {
          entries: [
            {
              medicationId: this.medicationId,
              idempotencyKey: key,
              skipped: false,
              ...entry,
            },
          ],
        },
      });
      const e = (
        r.data?.entries as
          { status: string; id?: string; intake?: { id: string } }[] | undefined
      )?.[0];
      return {
        status: e?.status === "skipped" ? 422 : r.status,
        id: e?.intake?.id ?? e?.id ?? null,
        already: e?.status === "alreadyTaken",
        error: r.error ?? e?.status ?? null,
      };
    };
    type Answer = {
      status: number;
      id: string | null;
      already: boolean;
      error: string | null;
    };
    const telegram = async (
      slot: number,
      skip: boolean,
    ): Promise<Answer | null> => {
      const messageId = this.chain.seed * 100 + this.key;
      const clock = this.local(slot).slice(6);
      const schedule = await this.prisma.medicationSchedule.findFirst({
        where: {
          medicationId: this.medicationId,
          timesOfDay: { has: clock },
        },
      });
      if (!schedule) return null;
      // The button carries the dose it was sent for.
      const tap = {
        chatId: "chain",
        messageId,
        dose: {
          date: new Date(slot)
            .toLocaleString("sv-SE", { timeZone: this.tz })
            .slice(0, 10),
          timeOfDay: clock,
        },
      };
      // One message a phase: a second one of the same dose is a later phase.
      for (const phase of ["GREEN", "YELLOW", "ORANGE", "RED"] as const) {
        const row = await this.prisma.telegramReminderMessage
          .create({
            data: {
              recipientUserId: this.userId,
              medicationId: this.medicationId,
              scheduleId: schedule.id,
              chatId: "chain",
              messageId,
              phase,
              date: new Date(slot)
                .toLocaleString("sv-SE", { timeZone: this.tz })
                .slice(0, 10),
              timeOfDay: clock,
            },
          })
          .catch(() => null);
        if (row) break;
      }
      let result: Answer;
      if (skip) {
        const answer = (await markMedicationSkipped({
          userId: this.userId,
          userTz: this.tz,
          medicationId: this.medicationId,
          ...tap,
          tap,
        } as never)) as unknown;
        // A button for a dose the plan cannot tell any more stores nothing.
        const before =
          answer !== null && typeof answer === "object" && "slot" in answer
            ? (answer as { before?: { takenAt: Date | null } | null }).before
            : null;
        result = {
          status: answer === null ? 422 : 200,
          id: null,
          already: answer === "alreadyTaken" || Boolean(before?.takenAt),
          error: answer === null ? "cannot be answered" : String(answer),
        };
      } else {
        const answer = await markMedicationTaken(
          this.userId,
          this.medicationId,
          key,
          "en",
          this.tz,
          tap as never,
        );
        result = {
          status: answer.ok ? 200 : 422,
          id: null,
          already: /already/.test(answer.message),
          error: answer.message,
        };
      }
      const newest =
        (await this.entries()).find((r) => !old.has(r.id)) ??
        (await this.entries())[0];
      result.id = newest?.id ?? null;
      return result;
    };
    const ticked = async (rowId: string, skip: boolean): Promise<Answer> => {
      const answer = answerOf(
        await this.call(who, statusPOST, {
          method: "POST",
          route: "/api/medications/intake",
          body: {
            intakeId: rowId,
            status: skip ? "skipped" : "taken",
            ...(!skip && { takenAt: iso(this.now) }),
          },
        }),
      );
      answer.id ??= rowId;
      old.delete(rowId);
      return answer;
    };
    const byToken = async (): Promise<Answer> => {
      const r = (await callRoute(
        ingestPOST as Parameters<typeof callRoute>[0],
        {
          method: "POST",
          route: "/api/ingest/medication",
          auth: { kind: "bearer", token: await this.ingestToken() },
          body: {
            medicationName: "M",
            takenAt: iso(this.now),
            idempotencyKey: key,
          },
        } as Parameters<typeof callRoute>[1],
      )) as {
        status: number;
        data: Record<string, unknown> | null;
        error: string | null;
      };
      return answerOf(r);
    };
    /** One take, by one of all the ways there are, now. */
    const take = async (
      slot: number | null,
      again = 0,
      takenAt = this.now,
    ): Promise<Answer> => {
      const now = iso(takenAt);
      // Another device, another key.
      if (again && this.isWide) key = `chain-${this.chain.seed}-${++this.key}`;
      const named = slot === null ? null : iso(slot);
      const row = before.today.find(
        (x) => x.at === slot && !["taken", "skipped"].includes(x.state),
      );
      const isOwner = who === "owner" && !this.paused;
      // Notification, widget, lock screen and Siri: bulk, with both times.
      const phone = async () => {
        const pinned = await batch({
          takenAt: now,
          scheduledFor: named,
          forceSlotInstant: named,
        });
        // Refused, the app sends the dose once more by its name alone.
        return again && this.isWide && pinned.status >= 300
          ? batch({ takenAt: now, scheduledFor: named })
          : pinned;
      };
      const ways: [string, () => Promise<Answer | null>][] =
        named === null
          ? [
              ["page", () => post({ skipped: false, takenAt: now })],
              ["page, no time", () => post({ skipped: false })],
              ...(who === "owner"
                ? [
                    ["bulk", () => batch({ takenAt: now })] as [
                      string,
                      () => Promise<Answer>,
                    ],
                  ]
                : []),
              ...(isOwner
                ? [["token", byToken] as [string, () => Promise<Answer>]]
                : []),
            ]
          : [
              [
                "page",
                () =>
                  post({ skipped: false, takenAt: now, scheduledFor: named }),
              ],
              [
                "page, no time",
                () => post({ skipped: false, scheduledFor: named }),
              ],
              [
                "pin",
                () =>
                  post({
                    skipped: false,
                    takenAt: now,
                    forceSlotInstant: named,
                  }),
              ],
              ...(who === "owner"
                ? ([
                    [
                      "bulk",
                      () => batch({ takenAt: now, scheduledFor: named }),
                    ],
                    ["phone", phone],
                    ["phone", phone],
                  ] as [string, () => Promise<Answer>][])
                : []),
              ...(row
                ? ([
                    ["row", () => ticked(row.id, false)],
                    ["row", () => ticked(row.id, false)],
                  ] as [string, () => Promise<Answer>][])
                : []),
              ...(isOwner
                ? [
                    ["telegram", () => telegram(slot!, false)] as [
                      string,
                      () => Promise<Answer | null>,
                    ],
                  ]
                : []),
            ];
      const [name, send] = pick(
        ways,
        (step.a * 7.31 + step.b * 3.77 + again * 0.37) % 1,
      )!;
      this.way = name;
      return (await send()) ?? (await ways[0]![1]())!;
    };
    /** The dose this answer names; null when it names none. */
    let named: number | null = null;
    let skipped = false;
    /** How many other open doses may go with it. */
    let mayTake = 0;
    let undone = false;

    switch (op) {
      case "take named":
      case "take and undo":
        if (target === undefined) return;
        named = target;
        result = await take(target);
        undone = op === "take and undo";
        break;
      case "skip named":
      case "skip and undo":
        if (target === undefined) return;
        named = target;
        skipped = true;
        result = await post({ skipped: true, scheduledFor: iso(target) });
        undone = op === "skip and undo";
        break;
      case "old push tap":
      case "old push skip": {
        // A reminder from before the plans changed is still on the phone.
        const slot = pick(this.pushed, step.a);
        if (slot === undefined) return;
        this.pushed = this.pushed.filter((s) => s !== slot);
        if (before.asked.has(slot)) named = slot;
        skipped = op === "old push skip";
        // Its dose may stand at another time now; a removed one stands nowhere.
        mayTake = skipped && this.pushedBy === "remove plan" ? 0 : 1;
        result = await post({
          skipped,
          scheduledFor: iso(slot),
          ...(!skipped && { takenAt: iso(this.now) }),
        });
        say(`of ${this.local(slot)}`);
        break;
      }
      case "skip an as-needed dose": {
        // A dose on no planned time, recorded when it was needed.
        const clocks = this.plans
          .filter((p) => !p.asNeeded)
          .flatMap((p) => p.times);
        const dose = rows.find(
          (r) =>
            r.takenAt && !clocks.includes(this.local(+r.scheduledFor).slice(6)),
        );
        if (!dose || !this.plans.some((p) => p.asNeeded)) return;
        result = await post({
          skipped: true,
          scheduledFor: dose.scheduledFor.toISOString(),
        });
        say(`recorded at ${this.local(+dose.scheduledFor)}`);
        if (who === "owner" && result.status < 300 && result.id !== dose.id)
          throw new Broken(
            "stored",
            op,
            `the skip was not for it: ${before.text}`,
          );
        break;
      }
      case "take early":
      case "skip early": {
        // Tomorrow's tablet taken tonight, a weekly one days ahead.
        if (before.next === null || before.next > this.now + 3 * DAY) return;
        named = before.next;
        skipped = op === "skip early";
        result = skipped
          ? await post({ skipped: true, scheduledFor: iso(named) })
          : await take(named);
        break;
      }
      case "tap again later": {
        // The dose by its name, and minutes later once more without one.
        const slot = target;
        if (slot === undefined || slot > this.now || who === "reader") return;
        if (this.plans.some((p) => p.asNeeded)) return;
        const count = async () =>
          (await this.entries()).filter((r) => r.takenAt && !r.skipped).length;
        const none = await count();
        named = slot;
        mayTake = 1;
        result = await take(slot);
        const first = this.way;
        const once = await count();
        const gap = pick([1, 8, 30, 90], step.b)!;
        this.clock(this.now + gap * MINUTE);
        const between = await this.look();
        const second = await take(null, 1);
        this.way = `${first}, ${gap} min later by ${this.way} without a name`;
        const twice = await count();
        if (once !== none + 1 || result.already) break;
        // What else is due now, or could be meant.
        const open = between.today.filter(
          (r) => r.at !== slot && !["taken", "skipped"].includes(r.state),
        );
        const isDue = open.some(
          (r) => r.at <= this.now && ["due", "overdue"].includes(r.state),
        );
        const isNear =
          between.asked.size > 0 ||
          between.coming.some((at) => at - this.now <= 2 * HOUR) ||
          open.some((r) => Math.abs(r.at - this.now) <= 2 * HOUR);
        if (!isNear && twice !== once)
          throw new Broken(
            "double tap",
            op,
            `by ${this.way}: two doses for ${this.local(slot)}, nothing else was due, now ${(
              await this.entries()
            )
              .filter((r) => r.takenAt)
              .slice(0, 3)
              .map(
                (r) =>
                  `${this.local(+r.scheduledFor)}<-${this.local(+r.takenAt!)} ${r.attributionSource}`,
              )
              .join(", ")}: ${between.text}`,
          );
        // Within two hours of a planned dose it can be the same one once more.
        const saysSo = second.already || this.way.includes("token");
        if (isDue && this.plans.length > 1 && twice !== once + 1 && !saysSo)
          throw new Broken(
            "double tap",
            op,
            `by ${this.way}: another dose was due and nothing was stored (${second.status}): ${between.text}`,
          );
        break;
      }
      case "two pictures": {
        // A phone that has not loaded since still offers the older date.
        const dates = [...this.offered];
        const first = dates.at(-1);
        if (first === undefined) return;
        const count = async () =>
          (await this.entries()).filter((r) => r.takenAt && !r.skipped).length;
        const none = await count();
        const one = await take(first);
        const gap = pick([1, 30, 125, 300], step.b)!;
        for (const old of dates.slice(0, -1)) {
          await this.remindUntil(this.now + gap * MINUTE);
          const two = await take(old, 1);
          say(
            `${this.local(first)} -> ${one.status}, then ${this.local(old)} -> ${two.status}${two.already ? " already taken" : ""}`,
          );
        }
        if (dates.length === 1) say(`${this.local(first)} -> ${one.status}`);
        const stored = (await count()) - none;
        if (one.status < 300 && stored !== 1)
          throw new Broken(
            "two pictures",
            op,
            `${this.names(dates)} is one open dose, and ${stored} are on record: ${before.text}`,
          );
        await this.look();
        return;
      }
      case "offline queue": {
        const picture = this.picture;
        if (!picture || this.paused || this.movedAt > -Infinity) return;
        const dates: number[] = [];
        for (let i = 0; i < 40; i++) {
          const [year, month, day, hour, minute] = new Date(picture.first)
            .toLocaleString("sv-SE", { timeZone: this.tz })
            .split(/[-: ]/)
            .map(Number);
          const at = +(zonedWallClockToUtc(
            {
              year,
              month,
              day: day! + i * picture.days,
              hour,
              minute,
            } as Parameters<typeof zonedWallClockToUtc>[0],
            this.tz,
          ) as Date);
          if (at + 10 * MINUTE > this.now) break;
          dates.push(at);
        }
        const kept = dates.slice(-3);
        if (kept.length === 0) return;
        // Another device answers the dose the list names before the phone is back.
        const listed = asked.find((x) => x <= this.now);
        if (step.a < 0.5 && listed !== undefined) {
          const one = await take(listed);
          say(`${this.local(listed)} on another device -> ${one.status}`);
          await this.remindUntil(this.now + 180 * MINUTE);
        }
        const isNewestFirst = step.b < 0.5;
        if (isNewestFirst) kept.reverse();
        for (const date of kept) {
          const takenAt = date + 5 * MINUTE;
          const known = (await this.entries()).filter((r) => r.takenAt);
          const isKnown = known.some(
            (r) =>
              this.dayOf(+r.scheduledFor) === this.dayOf(date) ||
              Math.abs(+r.takenAt! - takenAt) <= 2 * HOUR,
          );
          const body = { takenAt: iso(takenAt), scheduledFor: iso(date) };
          key = `chain-${this.chain.seed}-${++this.key}`;
          let sent = await batch(
            step.a * 10 - Math.floor(step.a * 10) < 0.6
              ? { ...body, forceSlotInstant: iso(date) }
              : body,
          );
          if (sent.status >= 300) sent = await batch(body);
          say(
            `${isNewestFirst ? "newest" : "oldest"} first: ${this.local(date)} taken ${this.local(takenAt)} -> ${sent.status}${sent.already ? " already taken" : ""}`,
          );
          const stored = (await this.entries()).filter((r) => r.takenAt);
          if (!isKnown && !stored.some((r) => +r.takenAt! === takenAt))
            throw new Broken(
              "offline",
              op,
              `the take of ${this.local(takenAt)} is on record nowhere: ${before.text}`,
            );
          if (known.some((r) => !stored.some((x) => x.id === r.id)))
            throw new Broken(
              "offline",
              op,
              `the take of ${this.local(takenAt)} put another one away: ${before.text}`,
            );
        }
        await this.look();
        return;
      }
      case "second device": {
        // The watch and the list answer the same dose.
        const slot = target;
        if (slot === undefined || slot > this.now + 6 * HOUR) return;
        const count = async () =>
          (await this.entries()).filter((r) => r.takenAt && !r.skipped).length;
        const none = await count();
        named = slot;
        result = await take(slot);
        const first = this.way;
        const once = await count();
        // Or the phone was offline and sends hours later.
        const isLate = this.isWide && who !== "reader";
        const late = [0, 41, 75, 200, 420][Math.floor(step.a * 499) % 5]!;
        const then =
          this.now +
          (isLate ? late * MINUTE : 0) +
          Math.round(3 + step.b * 50) * 1000;
        // The reminders go on in those hours.
        if (isLate && late > 0) await this.remindUntil(then);
        else this.clock(then);
        // Taken now, as planned, or some hours ago.
        const at = [this.now, slot, this.now - 130 * MINUTE, slot + 3 * MINUTE][
          Math.floor(step.b * 499) % 4
        ]!;
        const second = await take(
          slot,
          1,
          this.isWide && at <= this.now ? at : this.now,
        );
        this.way = `${first}, then ${this.way}`;
        const twice = await count();
        if (isLate && late > 0 && (second.id ?? result.id)) {
          say(
            `by ${this.way}, ${late} min later: the dose of ${this.local(slot)} -> ${result.status} and ${second.status}${second.already ? " already taken" : ""}, ${twice - none} on record`,
          );
        }
        if (second.already && answers.some((x) => x.id === second.id))
          throw new Broken(
            "answer",
            op,
            `by ${this.way}: the answer names another dose than ${this.local(slot)}: ${before.text}`,
          );
        if (result.status < 300 && !result.already && twice - none > 1)
          throw new Broken(
            "double tap",
            op,
            `by ${this.way}: ${this.local(slot)} is on record ${twice - none} times, answered ${second.status}${second.already ? " already taken" : ""}: ${before.text}`,
          );
        if (once > none && twice < once)
          throw new Broken(
            "double tap",
            op,
            `by ${this.way}: the dose of ${this.local(slot)} is gone`,
          );
        if (isLate && late > 0) {
          // Hours have passed: the other doses went on, only this one is asked.
          const after = await this.look();
          if (result.status < 300 && result.id && !this.isAroundMove(slot)) {
            this.answered.set(slot, { entry: result.id, skipped: false });
            this.checkNamed(after, op);
          }
          return;
        }
        break;
      }
      case "take hours early": {
        // A dose of today, one to six hours before its time.
        const coming = before.today
          .filter(
            (x) =>
              !["taken", "skipped"].includes(x.state) && x.at > this.now + HOUR,
          )
          .map((x) => x.at)
          .sort((x, y) => x - y);
        const slot = pick(coming, step.a);
        if (slot === undefined || who === "reader") return;
        const at = slot - Math.round((1 + step.b * 4.9) * 60) * MINUTE;
        if (at > this.now) {
          this.clock(at);
          before = await this.look();
        }
        named = slot;
        result = await take(slot);
        if (
          who !== "adder" &&
          !this.isAroundMove(slot) &&
          (result.status >= 300 || result.already)
        )
          throw new Broken(
            "named",
            op,
            `by ${this.way}: the early take of ${this.local(slot)} was not accepted (${result.status}${result.already ? ", already taken" : ` ${result.error}`}): ${before.text}`,
          );
        break;
      }
      case "card button":
      case "card skip button": {
        const slot = cardTakeSlot(
          before.card.dose,
          // The public release reads the next dose alone.
          "takeWindow" in entryForm
            ? before.card
            : (before.card.nextDueAt as never),
          new Date(this.now),
        );
        // With such a dose the button opens the form instead.
        if (!slot || slot.asks) return;
        skipped = op === "card skip button";
        const isExtra = slot.binding === "extra";
        if (skipped && isExtra) return;
        named = isExtra ? null : +slot.at;
        mayTake = isExtra && this.plans.length === 1 ? 1 : 0;
        result = await post(
          skipped
            ? { skipped, scheduledFor: slot.at.toISOString() }
            : { skipped, ...takeFields(slot.binding, slot.at) },
        );
        break;
      }
      case "take all due": {
        const now = new Date(this.now);
        const state = liveDoseState(before.card.dose, now);
        if (!["due", "overdue", "missed"].includes(state ?? "")) return;
        const slot = cardDisplayedSlot(
          before.card.dose,
          before.card.nextDueAt,
          now,
        );
        named = slot && +slot;
        result = await post({
          skipped: false,
          ...(slot && { scheduledFor: slot.toISOString() }),
        });
        break;
      }
      case "web form":
      case "web form from the card":
      case "web form for earlier": {
        const chosen =
          op === "web form from the card" ? pick(asked, step.a) : undefined;
        if (op === "web form from the card" && chosen === undefined) return;
        const taken =
          op === "web form for earlier"
            ? this.now - Math.round(step.b * 30) * HOUR
            : this.now;
        const filled = await this.fillForm(who, taken, chosen);
        named = filled.names;
        mayTake = 0;
        // One plan counted from the last dose moves with every take.
        if (named === null && this.plans.length === 1) mayTake = 1;
        result = await post({
          skipped: false,
          takenAt: iso(taken),
          ...filled.fields,
        });
        say(`taken ${this.local(taken)}, the form says ${filled.says}`);
        const only = asked.length === 1 ? asked[0]! : null;
        if (
          CHECKS_FORM &&
          named === null &&
          only !== null &&
          taken >= only &&
          (await this.look()).asked.has(only)
        ) {
          throw new Broken(
            "form",
            op,
            `it offers nothing, and ${this.local(only)} is still asked for: ${before.text}`,
          );
        }
        break;
      }
      case "range of past days": {
        if (who !== "owner" || this.chain.profile === "managed") return;
        const day = (ms: number) =>
          new Date(ms)
            .toLocaleString("sv-SE", { timeZone: this.tz })
            .slice(0, 10);
        const r = await this.call(who, rangePOST, {
          method: "POST",
          route: "/api/medications/{id}/intake/backfill",
          params: { id: this.medicationId },
          body: { from: day(this.now - 2 * DAY), to: day(this.now - DAY) },
        });
        say(`-> ${r.status}`);
        const after = await this.look();
        this.checkNamed(after, op);
        this.checkToday(before, after, op);
        return;
      }
      case "take back dated": {
        if (asked.length === 0) return;
        named = target!;
        const taken = Math.min(
          this.now,
          target! + Math.round(step.b * 270 - 90) * MINUTE,
        );
        result = await post({
          skipped: false,
          takenAt: iso(taken),
          scheduledFor: iso(target!),
        });
        say(`taken ${this.local(taken)}`);
        break;
      }
      case "take":
        mayTake = 1;
        result = await take(null);
        break;
      case "skip":
        mayTake = 1;
        result = await post({ skipped: true });
        break;
      case "extra": {
        // People type round times: also the very minute a dose is due.
        // Open or answered, the planned dose stays as it is.
        const done = rows.filter(
          (r) =>
            r.takenAt &&
            !r.skipped &&
            this.dayOf(+r.scheduledFor) === this.dayOf(this.now) &&
            +r.scheduledFor <= this.now,
        );
        const beside =
          step.b >= 0.4 && step.b < 0.6 ? pick(done, step.a) : undefined;
        const due = step.b < 0.4 ? pick(asked, step.a) : undefined;
        const taken = due ?? (beside ? +beside.scheduledFor : this.now);
        result = await post({
          skipped: false,
          takenAt: iso(taken),
          extraDose: true,
        });
        say(`taken ${this.local(taken)}`);
        mayTake = this.plans.length === 1 && this.plans[0]!.every ? 1 : 0;
        const now = await this.entries();
        const grown =
          now.filter((r) => r.takenAt && !r.skipped).length -
          rows.filter((r) => r.takenAt && !r.skipped).length;
        const kept =
          !beside ||
          now.some(
            (r) =>
              r.id === beside.id &&
              +r.scheduledFor === +beside.scheduledFor &&
              +r.takenAt! === +beside.takenAt!,
          );
        // The same button twice is one dose. Before that it is stored.
        const again = rows.some(
          (r) =>
            r.takenAt &&
            !r.skipped &&
            +r.takenAt === +r.scheduledFor &&
            Math.abs(+r.takenAt - taken) < MINUTE,
        );
        if (
          result.status < 300 &&
          (result.already ? !again : grown !== 1 || !kept)
        )
          throw new Broken(
            "extra",
            op,
            `an extra dose at ${this.local(taken)}: ${grown} more doses${kept ? "" : ", and the planned one changed"}: ${before.text}`,
          );
        break;
      }
      case "batch":
        mayTake = 1;
        result = await batch({
          takenAt: iso(this.now),
          scheduledFor: iso(this.now),
        });
        break;
      case "same tap again": {
        // A double tap is one dose; after more than a minute it is two.
        const way = pick(["page", "page extra", "telegram", "batch"], step.b)!;
        const gap = step.a < 0.5 ? 2 : 61;
        if (way === "telegram" && (who === "reader" || this.paused)) return;
        mayTake = 2;
        const tap = async (nth: number) => {
          const at = iso(this.now);
          if (way === "telegram") {
            const answer = await markMedicationTaken(
              this.userId,
              this.medicationId,
              `${key}-${nth}`,
              "en",
              this.tz,
            );
            return {
              status: answer.ok ? 200 : 422,
              id: null,
              already: /already/.test(answer.message),
              error: answer.message,
            };
          }
          if (way === "batch")
            return batch({
              takenAt: at,
              scheduledFor: at,
              idempotencyKey: `${key}-${nth}`,
            });
          return post({
            skipped: false,
            takenAt: at,
            ...(way === "page extra" && { extraDose: true }),
          });
        };
        const count = () =>
          this.prisma.medicationIntakeEvent.count({
            where: {
              medicationId: this.medicationId,
              deletedAt: null,
              takenAt: { not: null },
            },
          });
        const first = await tap(1);
        const once = await count();
        this.clock(this.now + gap * 1000);
        result = await tap(2);
        const twice = await count();
        say(`${way} after ${gap} s: ${result.status} ${result.already}`);
        result.id ??= (await this.entries())[0]?.id ?? null;
        // By every way and with any key.
        const isOne = gap === 2;
        if (
          this.plans.some((p) => p.asNeeded) &&
          first.status < 300 &&
          (twice - once !== (isOne ? 0 : 1) || (isOne && !result.already))
        )
          throw new Broken(
            "double tap",
            op,
            `${way}, again after ${gap} s: ${twice - once} more doses, answered ${result.status}${result.already ? " already taken" : ""}`,
          );
        break;
      }
      case "batch named":
        if (target === undefined) return;
        named = target;
        result = await batch({
          takenAt: iso(this.now),
          scheduledFor: iso(target),
        });
        break;
      case "tap on the row":
      case "skip on the row": {
        const row = before.today.find(
          (r) => r.at === target && ["due", "overdue"].includes(r.state),
        );
        if (!row || !before.asked.has(row.at)) return;
        named = row.at;
        skipped = op === "skip on the row";
        result = await ticked(row.id, skipped);
        break;
      }
      case "telegram":
      case "telegram skip": {
        if (asked.length === 0 || this.paused) return;
        named = target!;
        skipped = op === "telegram skip";
        const answer = await telegram(target!, skipped);
        if (!answer) return;
        result = answer;
        break;
      }
      case "health copy": {
        // One copy of a take; a second one is another dose.
        const take = rows.find((r) => r.takenAt);
        if (
          !this.chain.mirrored ||
          !take ||
          take.externalId ||
          this.now - +take.takenAt! > 12 * HOUR
        )
          return;
        const copied = Math.min(
          this.now,
          +take.takenAt! + pick([0, 1, 2, 4], step.a)! * MINUTE,
        );
        // A copy nearer to an open dose than to the take is not told from a dose.
        if (
          asked.some(
            (s) => Math.abs(s - copied) <= Math.abs(copied - +take.takenAt!),
          )
        )
          return;
        result = await batch({
          externalId: key,
          source: "APPLE_HEALTH",
          takenAt: iso(copied),
          scheduledFor: iso(copied),
        });
        say(`of ${this.local(+take.takenAt!)} at ${this.local(copied)}`);
        break;
      }
      case "edit time a little":
      case "edit time a lot": {
        const entry =
          last &&
          rows.filter((r) => r.takenAt)[
            Math.floor(
              step.b * Math.min(3, rows.filter((r) => r.takenAt).length),
            )
          ];
        if (!entry?.takenAt) return;
        const by =
          op === "edit time a little"
            ? pick([-15, -3, 3, 15], step.a)!
            : pick([-600, -90, 90, 1440], step.a)!;
        const round = asked.find(
          (s) => Math.abs(s - +entry.takenAt!) <= 30 * MINUTE,
        );
        const taken =
          op === "edit time a little" && round !== undefined && step.b < 0.3
            ? round
            : +entry.takenAt + by * MINUTE;
        if (taken > this.now || taken === +entry.takenAt) return;
        const r = await this.call(who, entryPUT, {
          method: "PUT",
          route: "/api/medications/{id}/intake/{eventId}",
          params: { id: this.medicationId, eventId: entry.id },
          body: { takenAt: iso(taken) },
        });
        say(
          `${this.local(+entry.takenAt)} to ${this.local(taken)} -> ${r.status}`,
        );
        if (r.status < 300) {
          const id = (r.data?.id as string) ?? entry.id;
          for (const [slot, by_] of this.answered)
            if (by_.entry === entry.id) {
              if (op === "edit time a lot") this.answered.delete(slot);
              else by_.entry = id;
            }
        }
        const after = await this.look();
        if (who === "reader") this.sameFor(before, after, r.status);
        await this.releaseRolling();
        this.checkNamed(after, op);
        if (op === "edit time a little")
          this.checkOthers(before, after, null, 0, op);
        return;
      }
      case "delete several":
      case "clear the history": {
        const all = op === "clear the history";
        const gone = all ? rows : rows.slice(0, 3);
        if (gone.length === 0) return;
        const r = all
          ? await this.call(who, purgeDELETE, {
              method: "DELETE",
              route: "/api/medications/{id}/intake/purge",
              params: { id: this.medicationId },
            })
          : await this.call(who, bulkDeletePOST, {
              method: "POST",
              route: "/api/medications/{id}/intake/bulk-delete",
              params: { id: this.medicationId },
              body: { eventIds: gone.map((e) => e.id) },
            });
        say(`${gone.length} -> ${r.status}`);
        if (all && r.status < 300) {
          const pack = await this.prisma.medicationInventoryItem.findFirst({
            where: { medicationId: this.medicationId },
          });
          this.cleared = PACK - Number(pack!.unitsRemaining);
        }
        if (r.status < 300)
          for (const [slot, by] of this.answered)
            if (all || gone.some((e) => e.id === by.entry))
              this.answered.delete(slot);
        const after = await this.look();
        if (who === "reader") this.sameFor(before, after, r.status);
        await this.releaseRolling();
        this.checkNamed(after, op);
        this.checkOthers(before, after, null, 0, op, true);
        return;
      }
      case "import a list": {
        // Yesterday at this hour and now, as a list from another app.
        if (who !== "owner") return;
        const taken = [this.now - DAY, this.now].map((at) => new Date(at));
        const job = await this.prisma.medicationIntakeImportJob.create({
          data: {
            recordUserId: this.userId,
            actorUserId: this.userId,
            medicationId: this.medicationId,
            progress: {
              processed: 0,
              total: taken.length,
              imported: 0,
              skippedByReason: {},
              touchedDays: [],
              rollupProcessed: 0,
            },
            payload: {
              origin: "file-import",
              entries: taken.map((at, i) => ({
                scheduledFor: at.toISOString(),
                takenAt: at.toISOString(),
                idempotencyKey: medicationImportIdempotencyKey(
                  this.medicationId,
                  at,
                ),
                sourceLine: i + 1,
              })),
            },
          },
        });
        const done = await processMedicationIntakeImportJob(job.id);
        say(`of two takes -> ${done?.imported} written`);
        const after = await this.look();
        await this.releaseRolling();
        this.checkNamed(after, op);
        this.checkOthers(before, after, null, 2, op, true);
        return;
      }
      case "delete": {
        if (!last) return;
        const r = await this.call(who, entryDELETE, {
          method: "DELETE",
          route: "/api/medications/{id}/intake/{eventId}",
          params: { id: this.medicationId, eventId: last.id },
        });
        say(
          `${last.takenAt ? this.local(+last.takenAt) : `skip of ${this.local(+last.scheduledFor)}`} -> ${r.status}`,
        );
        if (r.status < 300)
          for (const [slot, by] of this.answered)
            if (by.entry === last.id) this.answered.delete(slot);
        const after = await this.look();
        if (who === "reader") this.sameFor(before, after, r.status);
        await this.releaseRolling();
        this.checkNamed(after, op);
        this.checkOthers(before, after, null, 0, op, true);
        return;
      }
      case "reassign": {
        const entry = rows.filter((r) => r.takenAt)[0];
        if (!entry?.takenAt || asked.length === 0) return;
        // No screen offers today's dose for a take of weeks ago.
        if (Math.abs(target! - +entry.takenAt) > 3 * DAY) return;
        const r = await this.call(who, entryPUT, {
          method: "PUT",
          route: "/api/medications/{id}/intake/{eventId}",
          params: { id: this.medicationId, eventId: entry.id },
          body: { forceSlotInstant: iso(target!) },
        });
        say(
          `${this.local(+entry.takenAt)} to the dose of ${this.local(target!)} -> ${r.status}`,
        );
        const after = await this.look();
        if (who === "reader") return this.sameFor(before, after, r.status);
        const isNear = +entry.takenAt >= target! - 6 * HOUR;
        if (r.status >= 300) {
          if (isNear && who === "owner")
            throw new Broken(
              "named",
              op,
              `the open dose of ${this.local(target!)} cannot be assigned (${r.status} ${r.error}): ${after.text}`,
            );
          return;
        }
        for (const [slot, by] of this.answered)
          if (by.entry === entry.id) this.answered.delete(slot);
        this.answered.set(target!, {
          entry: (r.data?.id as string) ?? entry.id,
          skipped: false,
        });
        await this.releaseRolling();
        this.checkNamed(after, op);
        this.checkOthers(before, after, target!, 0, op, true);
        return;
      }
      case "change time":
      case "change kind":
      case "change weekday":
      case "change rhythm":
      case "new interval":
      case "change amount":
      case "add plan":
      case "remove plan": {
        if (who !== "owner" && who !== "manager") return;
        const plans = this.plans.map((p) => ({ ...p, times: [...p.times] }));
        const at = Math.floor(step.a * plans.length);
        /** Today's dose of a fixed plan whose time moves: from, to. */
        let moved: [number, number] | null = null;
        if (op === "change time") {
          if (plans[at]!.asNeeded) return;
          const others = plans.filter((_, i) => i !== at);
          if (
            others.some((p) =>
              p.times.some((t) => plans[at]!.times.includes(t)),
            )
          )
            return;
          const [h, m] = plans[at]!.times.at(-1)!.split(":").map(Number);
          plans[at]!.times[plans[at]!.times.length - 1] =
            `${String((h! + (step.b < 0.5 ? 1 : 23)) % 24).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
          const all = plans.flatMap((p) => p.times);
          if (new Set(all).size < all.length) return;
          const weekday = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"][
            new Date(
              new Date(this.now).toLocaleDateString("sv-SE", {
                timeZone: this.tz,
              }) + "T12:00:00Z",
            ).getUTCDay()
          ]!;
          const { every, byDay } = plans[at]!;
          if (!every && (!byDay || byDay.split(",").includes(weekday))) {
            moved = [
              this.today(this.plans[at]!.times.at(-1)!),
              this.today(plans[at]!.times.at(-1)!),
            ];
          }
          plans[at]!.times.sort();
        }
        if (op === "change weekday") {
          // Once a week, on another day than now.
          const was = plans[at]!;
          if (was.asNeeded || was.times.length > 1) return;
          const day = pick(
            ["MO", "TU", "WE", "TH", "FR", "SA", "SU"].filter(
              (d) => d !== was.byDay,
            ),
            step.b,
          )!;
          if (plans.some((p, i) => i !== at && p.times.includes(was.times[0]!)))
            return;
          plans[at] = {
            ...some(day, was.times[0]!),
            ...(was.units && { units: was.units }),
          };
        }
        if (op === "change rhythm") {
          // Days and time at once, from rare to rare.
          const rare = plans.flatMap((p, i) => (rhythmOf(p) >= 7 ? [i] : []));
          const which = pick(rare, step.a);
          if (which === undefined) return;
          const was = plans[which]!;
          const time = pick(
            [was.times[0]!, "08:00", "18:00", "20:30", "12:00"],
            (step.b * 97) % 1,
          )!;
          if (plans.some((p, i) => i !== which && p.times.includes(time)))
            return;
          const days = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
          const is = pick(
            [
              ...days.map((d) => some(d, time)),
              from(7, time),
              from(10, time),
              from(14, time),
              from(28, time),
              // Most often one of the next three days.
              ...[1, 2, 3, 1, 2, 3, 1, 2, 3].map((d) =>
                some(days[(new Date(this.now).getUTCDay() + 6 + d) % 7]!, time),
              ),
            ],
            step.b,
          )!;
          if (is.every === was.every && is.byDay === was.byDay) return;
          plans[which] = { ...is, ...(was.units && { units: was.units }) };
        }
        if (op === "change kind") {
          // Fixed days, counted from the last dose, as needed, and back.
          const was = plans[at]!;
          const time = was.times[0]!;
          // Two plans of one minute are one dose: which of them changed?
          if (plans.some((p, i) => i !== at && p.times.includes(time))) return;
          const kinds = [
            from(7, time),
            fixed(time),
            from(1, time),
            some("MO,WE,FR", time),
            { times: [time], asNeeded: true },
            from(3, time),
          ].filter(
            (p) =>
              (p.every ?? p.byDay ?? p.asNeeded) !==
              (was.every ?? was.byDay ?? was.asNeeded),
          );
          plans[at] = {
            ...pick(kinds, step.b)!,
            ...(was.units && { units: was.units }),
          };
        }
        if (op === "new interval") {
          const was = plans[at]!;
          if (was.asNeeded || was.times.length > 1) return;
          const days = pick(
            [1, 2, 3, 5, 7, 14].filter((d) => d !== was.every),
            step.b,
          )!;
          plans[at] = {
            ...from(days, was.times[0]!),
            ...(was.units && { units: was.units }),
          };
        }
        if (op === "change amount")
          plans[at]!.units = (plans[at]!.units ?? 1) + 1;
        if (op === "add plan") {
          if (plans.length > 3) return;
          const was = plans.flatMap((p) => p.times);
          plans.push(
            pick(
              [
                from(7, "20:00"),
                fixed("21:00"),
                from(3, "12:00"),
                fixed("07:00"),
              ],
              step.b,
            )!,
          );
          // Two plans at one minute are two doses; that is played elsewhere.
          if (
            isUnclean(this.chain.seed) &&
            plans.at(-1)!.times.some((time) => was.includes(time))
          )
            return;
        }
        if (op === "remove plan") {
          if (plans.filter((p) => !p.asNeeded).length < 2) return;
          // Mostly the one whose dose is open.
          const open = plans.findIndex(
            (p) =>
              !p.asNeeded &&
              asked.some((s) => p.times.includes(this.local(s).slice(6))),
          );
          plans.splice(step.b < 0.6 && open >= 0 ? open : at, 1);
        }
        const r = await this.call(who, medicationPUT, {
          method: "PUT",
          route: "/api/medications/{id}",
          params: { id: this.medicationId },
          body: { schedules: plans.map(wire) },
        });
        say(
          `-> ${r.status}, now ${plans.map((p) => `${p.every ? `every ${p.every} days ` : p.byDay ? `${p.byDay} ` : ""}${p.times.join("/")}${p.asNeeded ? " as needed" : ""}${p.units ? ` x${p.units}` : ""}`).join(" + ")}`,
        );
        if (r.status >= 300) return;
        const clocks = new Set(
          plans
            .filter((p) =>
              this.plans.some(
                (q) =>
                  q.every === p.every &&
                  q.byDay === p.byDay &&
                  !p.asNeeded &&
                  q.asNeeded === p.asNeeded &&
                  q.times.join() === p.times.join(),
              ),
            )
            .flatMap((p) => p.times),
        );
        const hadOne = this.plans.length === 1;
        const changed = plans.findIndex(
          (p, i) => JSON.stringify(p) !== JSON.stringify(this.plans[i]),
        );
        if (plans.length !== this.plans.length || changed < 0) this.rest = null;
        else
          await this.restAfterChange(
            this.plans[changed]!,
            plans[changed]!,
            asked,
          );
        if (op !== "change amount" && asked.length > 0) {
          this.pushed = asked;
          this.pushedBy = op;
        }
        this.plans = plans;
        this.settledAt = this.now;
        // The day's dose moves with its time, answered or open.
        const ofMoved = moved && this.answered.get(moved[0]);
        if (moved && ofMoved) this.answered.set(moved[1], ofMoved);
        const after = await this.look();
        if (moved && !this.paused) {
          const [from, to] = moved;
          const isAnswered = rows.some(
            (x) =>
              +x.scheduledFor === from &&
              (x.takenAt || x.skipped) &&
              !x.autoMissed,
          );
          const shown = (seen: Seen, slot: number) =>
            seen.asked.has(slot) || seen.coming.includes(slot);
          // Missed already it stays missed, unless its new time is still to come.
          const wasMissed =
            !isAnswered &&
            !shown(before, from) &&
            before.today.some((x) => x.at === from && x.state === "missed");
          const isOnToday = after.today.some(
            (x) => x.at === to && !["taken", "skipped"].includes(x.state),
          );
          if (wasMissed && to < this.now && shown(after, to))
            throw new Broken(
              "moved",
              op,
              `${this.local(from)} was missed and is asked for at ${this.local(to)}: ${before.text} became ${after.text}`,
            );
          if (wasMissed && to > this.now && !isOnToday && !shown(after, to))
            throw new Broken(
              "moved",
              op,
              `${this.local(from)} was missed, its new time ${this.local(to)} is to come and is asked for nowhere: ${before.text} became ${after.text}`,
            );
          if (isAnswered && shown(after, to))
            throw new Broken(
              "moved",
              op,
              `${this.local(from)} was answered and is asked for again at ${this.local(to)}: ${before.text} became ${after.text}`,
            );
          if (
            !isAnswered &&
            shown(before, from) &&
            to <= this.now + 6 * HOUR &&
            !shown(after, to)
          )
            throw new Broken(
              "moved",
              op,
              `${this.local(from)} was open and is gone at ${this.local(to)}: ${before.text} became ${after.text}`,
            );
        }
        this.checkNamed(after, op);
        for (const slot of before.asked)
          if (
            !after.asked.has(slot) &&
            clocks.has(this.local(slot).slice(6)) &&
            this.now - slot < 3 * HOUR
          )
            throw new Broken(
              "others",
              op,
              `${this.local(slot)} of a plan that did not change is gone: ${before.text} became ${after.text}`,
            );
        // Nothing is asked for that was not open before or is not due today
        // under the new plan. The list names the earliest open dose only, so
        // beside another plan a later one can come to light.
        const earliest = Math.min(this.now, ...before.asked);
        const days = new Set([...before.asked].map((s) => this.dayOf(s)));
        // Counted from the last dose anew it may have been due for days.
        const isDueNow = (slot: number) =>
          plans.some(
            (p) =>
              p.every &&
              rows.some(
                (r) =>
                  this.dayOf(
                    +(r.takenAt ?? r.scheduledFor) + p.every! * DAY,
                  ) === this.dayOf(slot),
              ),
          );
        // The list names one dose: that of a counted plan missed before the
        // chain began was open all along.
        const wasOpen = (slot: number) =>
          isUnclean(this.chain.seed) &&
          slot < this.settledAt + DAY &&
          this.plans.some(
            (p) =>
              p.every &&
              p.times.includes(this.local(slot).slice(6)) &&
              plans.some(
                (q) => q.every === p.every && q.times.join() === p.times.join(),
              ),
          ) &&
          !rows.some(
            (r) => +r.scheduledFor === slot && (r.takenAt || r.skipped),
          );
        for (const slot of after.asked)
          if (
            !before.asked.has(slot) &&
            !wasOpen(slot) &&
            !isDueNow(slot) &&
            this.dayOf(slot) !== this.dayOf(this.now) &&
            !days.has(this.dayOf(slot)) &&
            (hadOne || slot < earliest)
          )
            throw new Broken(
              "plan",
              op,
              `${this.local(slot)} was not open before the change: ${before.text} became ${after.text}`,
            );
        return;
      }
      case "pause":
      case "resume": {
        if (
          (op === "pause") === this.paused ||
          (who !== "owner" && who !== "manager")
        )
          return;
        const r = await this.call(who, medicationPUT, {
          method: "PUT",
          route: "/api/medications/{id}",
          params: { id: this.medicationId },
          body: { active: op === "resume" },
        });
        say(`-> ${r.status}`);
        if (r.status >= 300) return;
        this.paused = op === "pause";
        this.settledAt = this.now;
        this.checkNamed(await this.look(), op);
        return;
      }
      case "move zone": {
        if (this.chain.profile === "managed") return;
        const zone = pick(
          ["Europe/London", "Europe/Athens", "America/New_York", "Asia/Tokyo"],
          step.a,
        )!;
        const { PUT } = await import("@/app/api/auth/me/timezone/route");
        const r = await this.call("owner", PUT, {
          method: "PUT",
          route: "/api/auth/me/timezone",
          body: { timezone: zone },
        });
        say(`to ${zone} -> ${r.status}`);
        if (r.status >= 300) return;
        this.tz = zone;
        this.rest = null;
        this.movedAt = this.now;
        this.answered.clear();
        this.settledAt = this.now;
        await this.look();
        return;
      }
      case "snooze": {
        const row = before.today.find(
          (r) => r.at === target && ["due", "overdue"].includes(r.state),
        );
        if (!row) return;
        const until = this.now + 60 * MINUTE;
        const r = await this.call(who, statusPOST, {
          method: "POST",
          route: "/api/medications/intake",
          body: {
            intakeId: row.id,
            status: "snoozed",
            snoozedUntil: iso(until),
          },
        });
        say(`${this.local(row.at)} -> ${r.status}`);
        const after = await this.look();
        if (who === "reader") return this.sameFor(before, after, r.status);
        if (r.status < 300) this.heldUntil = until;
        this.checkNamed(after, op);
        this.checkOthers(before, after, null, 0, op);
        return;
      }
      case "nightly pass":
        await (runIntakeAutoSkipPass as (p: unknown) => Promise<unknown>)(
          this.prisma,
        );
        say("");
        this.checkNamed(await this.look(), op);
        return;
      case "wait":
        say("");
        return;
    }

    if (!result) return;
    const written = result.id
      ? await this.prisma.medicationIntakeEvent.findUnique({
          where: { id: result.id },
        })
      : null;
    say(
      `${this.way ? `by ${this.way} ` : ""}${named === null ? "" : `the dose of ${this.local(named)} `}-> ${result.status}${written ? `, on ${this.local(+written.scheduledFor)}` : ""}${result.already ? " already taken" : ""}${result.status >= 300 ? ` ${result.error}` : ""}`,
    );
    const wasAsked = named !== null && before.asked.has(named);
    if (who !== "owner" && result.status === 403) {
      return this.sameFor(before, await this.look(), result.status);
    }
    if (who === "reader") {
      if (op.startsWith("telegram")) return;
      return this.sameFor(before, await this.look(), result.status);
    }
    if (
      named !== null &&
      wasAsked &&
      who !== "adder" &&
      !this.isAroundMove(named) &&
      (result.status >= 300 || result.already)
    ) {
      throw new Broken(
        "named",
        op,
        `the answer to the open dose of ${this.local(named)} was not accepted (${result.status}${result.already ? ", already taken" : ` ${result.error}`}): ${before.text}`,
      );
    }
    // "Already taken" is only ever said of the dose that was meant.
    const isOpen = (slot: number) =>
      before.asked.has(slot) ||
      before.coming.includes(slot) ||
      before.today.some((x) => x.at === slot && !isAnswer(x.state));
    if (
      result.already &&
      named !== null &&
      isOpen(named) &&
      !this.isAroundMove(named)
    )
      throw new Broken(
        "answer",
        op,
        `"already taken" for the open dose of ${this.local(named)}, by the entry on ${written ? this.local(+written.scheduledFor) : "-"}: ${before.text}`,
      );
    if (result.status >= 300) return;
    if (written?.takenAt && !written.skipped && !skipped) {
      const at = +written.scheduledFor;
      const isOnSkip = skips.some(
        (x) => x.id === written.id || +x.scheduledFor === at,
      );
      // Without a name, near the dose just skipped, it has always been that one.
      // For six hours also of a plan counted from the last dose.
      const isNearSkip =
        named === null &&
        (this.isFixed(at) || Math.abs(this.now - at) <= 6 * HOUR);
      // But a dose that is open goes before the one skipped.
      const waiting = [...before.asked].filter(
        (x) => x !== at && x <= this.now,
      );
      if (
        isOnSkip &&
        named === null &&
        waiting.length > 0 &&
        !this.isAroundMove(at)
      )
        throw new Broken(
          "skipped",
          op,
          `a take was filed on the skipped dose of ${this.local(at)}, and ${waiting.map((x) => this.local(x)).join(", ")} was open: ${before.text}`,
        );
      // A take that names a dose of one plan never answers another plan's.
      const planAt = (ms: number) =>
        this.plans.filter((p) => p.times.includes(this.local(ms).slice(-5)));
      const mine = named === null ? [] : planAt(named);
      if (
        named !== null &&
        at !== named &&
        at !== +written.takenAt &&
        mine.length > 0 &&
        planAt(at).some((p) => !mine.includes(p)) &&
        !this.isAroundMove(named) &&
        !this.isAroundMove(at)
      )
        throw new Broken(
          "other plan",
          op,
          `the take of ${this.local(named)} answers ${this.local(at)}: ${before.text}`,
        );
      // An old reminder names the dose it was sent for.
      const isNamed = at === named || op === "old push tap";
      if (isOnSkip && !isNamed && !isNearSkip)
        throw new Broken(
          "skipped",
          op,
          `a take was filed on the skipped dose of ${this.local(at)}: ${before.text}`,
        );
      if (
        named !== null &&
        !result.already &&
        isOpen(named) &&
        named > this.now &&
        // More than six hours before its time a take is an extra one.
        named - this.now <= 6 * HOUR &&
        !this.isAroundMove(named) &&
        at !== named
      )
        throw new Broken(
          "filed",
          op,
          `the take of ${this.local(named)} was filed on ${this.local(at)}: ${before.text}`,
        );
    }
    if (undone && result.id && !old.has(result.id)) {
      const r = await this.call("owner", entryDELETE, {
        method: "DELETE",
        route: "/api/medications/{id}/intake/{eventId}",
        params: { id: this.medicationId, eventId: result.id },
      });
      const after = await this.look();
      const lost = [...before.asked].filter((s) => !after.asked.has(s));
      const extra = [...after.asked].filter((s) => !before.asked.has(s));
      const isQuiet = this.paused || this.isAroundMove(named ?? this.now);
      if (r.status < 300 && !isQuiet && (lost.length || extra.length))
        throw new Broken(
          "undo",
          op,
          `before ${this.names(before.asked)}, after the undo ${this.names(after.asked)}: ${after.text}`,
        );
      this.checkNamed(after, op);
      return;
    }
    const after = await this.look();
    // A fixed dose further ahead than this is answered by nothing yet.
    if (
      named !== null &&
      !result.already &&
      (wasAsked ||
        skipped ||
        (this.isRolling(named) && !this.isFixed(named)) ||
        this.now >= named - 6 * HOUR)
    )
      this.answered.set(named, { entry: result.id ?? "", skipped });
    // Without a name: the open dose it was stored on is answered as well.
    const on = written && +written.scheduledFor;
    if (named === null && on !== null && before.asked.has(on))
      this.answered.set(on, { entry: result.id ?? "", skipped });
    await this.releaseRolling();
    this.checkNamed(after, op);
    this.checkOthers(before, after, named, mayTake, op);
    if (
      CHECKS_UNNAMED &&
      (op === "take" ||
        op === "batch" ||
        (op === "old push tap" && !wasAsked)) &&
      !result.already
    ) {
      const meant = this.meantBy(before, rows);
      // A fixed dose of another day goes first while its window is open.
      const isOnFixed =
        on !== null &&
        on < this.now + 2 * HOUR &&
        on !== +(written?.takenAt ?? 0) &&
        !this.isRolling(on);
      // Nearest in time to another dose of a counted plan that was open too.
      const isOnCounted =
        on !== null &&
        on !== +(written?.takenAt ?? 0) &&
        on !== meant &&
        this.plans.some(
          (p) =>
            p.every &&
            p.times.includes(this.local(on).slice(6)) &&
            Math.abs(
              ((this.now - on) / DAY / p.every) % 1 > 0.5
                ? 1 - (((this.now - on) / DAY / p.every) % 1)
                : ((this.now - on) / DAY / p.every) % 1,
            ) *
              p.every *
              DAY <=
              2 * HOUR,
        );
      if (
        meant !== null &&
        !isOnFixed &&
        !isOnCounted &&
        after.asked.has(meant)
      ) {
        throw new Broken(
          "unnamed",
          op,
          `it is for ${this.local(meant)}, which is still asked for: ${before.text} became ${after.text}`,
        );
      }
    }
    this.checkReminder(after, op);
  }

  /**
   * The open dose a take without a name is for, on a medication with several
   * plans of which one is counted from the last dose; null when it is for none
   * or the rule leaves it open here.
   */
  private meantBy(
    seen: Seen,
    rows: readonly {
      takenAt: Date | null;
      scheduledFor: Date;
      skipped: boolean;
    }[],
  ): number | null {
    if (this.plans.length < 2 || !this.plans.some((p) => p.every)) return null;
    const away = (slot: number) => Math.abs(slot - this.now);
    // Just recorded: the same dose again, or the closed rule's two hours.
    if (rows.some((r) => r.takenAt && away(+r.takenAt) <= 2 * HOUR))
      return null;
    // The nearest open one: two hours past, one hour ahead, a fixed one two.
    const near = [
      ...[...seen.asked].filter((s) => away(s) <= 2 * HOUR),
      ...seen.coming.filter(
        (s) => away(s) <= (this.isRolling(s) ? HOUR : 2 * HOUR),
      ),
    ].sort((x, y) => away(x) - away(y));
    if (near.length > 0) {
      // An answered dose nearer than that makes it an extra one.
      const isAnsweredNearer = rows.some(
        (r) => away(+r.scheduledFor) <= away(near[0]!),
      );
      return isAnsweredNearer || near[0]! > this.now ? null : near[0]!;
    }
    // A fixed one whose window may hold the tap goes before the overdue one.
    const fixed = seen.today.filter(
      (r) =>
        r.at <= this.now &&
        this.isFixed(r.at) &&
        ["due", "overdue", "missed"].includes(r.state),
    );
    // The missed dose of a second plan counted from its last one counts too, and
    // is on no list.
    const isAlone =
      seen.asked.size === 1 &&
      fixed.length === 0 &&
      this.plans.filter((p) => p.every).length === 1;
    return isAlone && !this.plans.some((p) => p.asNeeded)
      ? [...seen.asked][0]!
      : null;
  }
  private isFixed(slot: number): boolean {
    const clock = this.local(slot).slice(6);
    return this.plans.some(
      (p) => !p.every && !p.asNeeded && p.times.includes(clock),
    );
  }
  private isRolling(slot: number): boolean {
    const clock = this.local(slot).slice(6);
    return this.plans.some((p) => p.every && p.times.includes(clock));
  }
  /** The form of the public release: the open slots of the day of the take. */
  private async fillFormBefore(who: Who, taken: number) {
    const form = entryForm as unknown as {
      openSlotsOf(rows: unknown, day: unknown): unknown;
      attributeIntake(input: unknown): {
        kind: string;
        slot?: { instant: Date };
      };
      slotFieldsOf(attribution: unknown): Record<string, unknown>;
    };
    const day = localDayWindow(userDayKey(new Date(taken), this.tz), this.tz)!;
    const history = await this.call(who, historyGET, {
      method: "GET",
      route: "/api/medications/{id}/dose-history",
      params: { id: this.medicationId },
      query: {
        from: day.dayStart.toISOString(),
        to: new Date(+day.dayEnd - 1).toISOString(),
      },
    });
    const attribution = form.attributeIntake({
      takenAtLocal: new Date(taken).toISOString(),
      slots: form.openSlotsOf(history.data?.rows ?? [], day),
      skipped: false,
      countNear: true,
    });
    const names = attribution.slot ? +attribution.slot.instant : null;
    return {
      fields: form.slotFieldsOf(attribution) as ReturnType<
        typeof entryForm.slotFieldsOf
      >,
      names,
      says: `${attribution.kind}${names === null ? "" : ` ${this.local(names)}`}`,
    };
  }
  /** What the web's entry form fills in for a take, with its own reads. */
  private async fillForm(who: Who, taken: number, chosenAt?: number) {
    if (!("takeWindow" in entryForm)) return this.fillFormBefore(who, taken);
    const read = async (at: number) => {
      const day = localDayWindow(userDayKey(new Date(at), this.tz), this.tz)!;
      const { from, to } = entryForm.takeWindow(day);
      const history = await this.call(who, historyGET, {
        method: "GET",
        route: "/api/medications/{id}/dose-history",
        params: { id: this.medicationId },
        query: {
          from: from.toISOString(),
          to: to.toISOString(),
          earlierSlots: "true",
        },
      });
      return { day, ledger: history.data as unknown as entryForm.DayLedger };
    };
    const takenAt = new Date(taken).toISOString();
    const { day, ledger } = await read(taken);
    const offered = entryForm.slotsForTake(
      entryForm.openSlotsOf(ledger, day, takenAt),
      day,
      takenAt,
    );
    const slots =
      "markFixedSlots" in entryForm
        ? entryForm.markFixedSlots(
            offered,
            this.plans.map((p) => ({
              timesOfDay: p.times,
              rollingIntervalDays: p.every ?? null,
            })),
          )
        : offered;
    const own = chosenAt === undefined ? null : await read(chosenAt);
    const attribution = entryForm.attributeIntake({
      takenAt,
      slots,
      skipped: false,
      countNear: true,
      chosen:
        own &&
        (entryForm
          .openSlotsOf(own.ledger, own.day)
          .find((s) => +s.instant === chosenAt) ?? {
          slotHm: "",
          instant: new Date(chosenAt!),
        }),
    });
    const names =
      attribution.kind === "slot" || attribution.kind === "late"
        ? +attribution.slot.instant
        : null;
    return {
      fields: entryForm.slotFieldsOf(
        attribution,
        this.plans.length === 1 && this.plans[0]!.every !== undefined,
      ),
      names,
      says: `${attribution.kind}${names === null ? "" : ` ${this.local(names)}`}`,
    };
  }
  /** Doses of today stay as they are when only past days were written. */
  private checkToday(before: Seen, after: Seen, op: string) {
    const gone = [...before.asked].filter(
      (s) =>
        this.dayOf(s) === this.dayOf(this.now) &&
        !this.isRolling(s) &&
        !after.asked.has(s),
    );
    if (gone.length > 0) {
      throw new Broken(
        "others",
        op,
        `${this.names(gone)} was open and is gone: ${before.text} became ${after.text}`,
      );
    }
  }
  private checkOthers(
    before: Seen,
    after: Seen,
    named: number | null,
    mayTake: number,
    op: string,
    onlyFixed = false,
  ) {
    const isRolling = (slot: number) =>
      this.plans.some(
        (p) => p.every && p.times.includes(this.local(slot).slice(6)),
      );
    const gone = [...before.asked].filter(
      (s) =>
        s !== named &&
        !after.asked.has(s) &&
        !this.isAroundMove(s) &&
        !(onlyFixed && isRolling(s)) &&
        // Hours pass until the second device answers: its time may be over.
        !(
          ["second device", "tap again later", "take and undo"].includes(op) &&
          this.now - s > 3.5 * HOUR &&
          after.today.some((x) => x.at === s && x.state === "missed")
        ) &&
        // The list names the earliest open dose only.
        !(
          this.dayOf(s) !== this.dayOf(this.now) &&
          [...after.asked].some((a) => a < s && !before.asked.has(a))
        ),
    );
    if (gone.length > mayTake)
      throw new Broken(
        "others",
        op,
        `${this.names(gone)} was open and is gone: ${before.text} became ${after.text}`,
      );
  }
  private sameFor(before: Seen, after: Seen, status: number) {
    const shown = (seen: Seen) =>
      `${this.names(seen.asked)}; ${seen.today.map((r) => `${this.local(r.at)} ${r.state}`).join(", ")}`;
    if (status < 400 || shown(before) !== shown(after)) {
      throw new Broken(
        "reader",
        "write",
        `${status}, ${shown(before)} became ${shown(after)}`,
      );
    }
  }
}

async function play(
  chain: Chain,
): Promise<{ broken: Broken | null; log: string[]; did: string[] }> {
  sentTo.calls.length = 0;
  told.events.length = 0;
  const world = new World(chain);
  try {
    await world.open();
    for (const step of chain.steps) await world.step(step);
    await world.step({ op: "wait", who: "owner", minutes: 30, a: 0, b: 0 });
    await world.runOut();
  } catch (error) {
    if (error instanceof Broken) {
      world.log.push(...(await world.stored()));
      return { broken: error, log: world.log, did: world.did };
    }
    throw new Error(
      `chain ${chain.seed} (${chain.set}): ${world.log.join(" / ")}`,
      { cause: error },
    );
  } finally {
    // The reminder pass reads every active medication; this one is played.
    await world.close();
  }
  return { broken: null, log: world.log, did: world.did };
}

/** The fewest steps that still break the same rule. */
async function shorten(chain: Chain, first: Broken) {
  let best = { chain, broken: first, log: [] as string[] };
  for (let changed = true; changed;) {
    changed = false;
    for (let i = 0; i < best.chain.steps.length; i++) {
      const steps = best.chain.steps
        .filter((_, k) => k !== i)
        .map((s, k) =>
          k === i
            ? { ...s, minutes: s.minutes + best.chain.steps[i]!.minutes }
            : s,
        );
      for (const candidate of [
        steps,
        best.chain.steps.filter((_, k) => k !== i),
      ]) {
        const run = await play({ ...best.chain, steps: candidate });
        if (run.broken?.rule !== first.rule) continue;
        best = {
          chain: { ...best.chain, steps: candidate },
          broken: run.broken,
          log: run.log,
        };
        changed = true;
        break;
      }
      if (changed) break;
    }
  }
  if (best.log.length === 0) best.log = (await play(best.chain)).log;
  return best;
}

const COUNT = Number(process.env.CHAINS ?? 300);
const FROM = Number(process.env.CHAINS_FROM ?? 1);
const OUT = "journeys-out/known-all-1f.jsonl";
const ONLY = process.env.CHAINS_SET;
/** A list of seeds, instead of a range. */
const SEEDS = "100163,100166,100169,100172,100175".split(",").map(Number);
/** Off for a head from before the entry form offered overdue doses. */
const CHECKS_FORM = process.env.CHAINS_FORM !== "0";
/** Off for a head from before the rule. */
const CHECKS_UNNAMED = process.env.CHAINS_UNNAMED !== "0";

describe("chains of everything a person can do with a dose", () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await truncateAllTables(getPrismaClient());
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  const PER_TEST = 25;
  const seeds = SEEDS ?? Array.from({ length: COUNT }, (_, i) => FROM + i);
  const groups = Array.from(
    { length: Math.ceil(seeds.length / PER_TEST) },
    (_, i) => seeds.slice(i * PER_TEST, (i + 1) * PER_TEST),
  );
  it.each(groups.map((group) => [group[0], group] as const))(
    "holds the rules from seed %i on",
    async (_, group) => {
      const found: string[] = [];
      for (const seed of group) {
        const chain = (
          {
            "100163": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 1657,
                  a: 0.5073109329678118,
                  b: 0.8533658618107438,
                },
              ],
              seed: 100163,
            },
            "100166": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 230,
                  a: 0.7080576133448631,
                  b: 0.4814786082133651,
                },
                {
                  op: "extra",
                  who: "manager",
                  minutes: 205,
                  a: 0.1083990375045687,
                  b: 0.29209597781300545,
                },
              ],
              seed: 100166,
            },
            "100169": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 2505,
                  a: 0.12433614674955606,
                  b: 0.5744397286325693,
                },
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 1440,
                  a: 0.14822018309496343,
                  b: 0.6702379730995744,
                },
              ],
              seed: 100169,
            },
            "100172": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2970,
                  a: 0.5673243168275803,
                  b: 0.5997212631627917,
                },
                {
                  op: "tap on the row",
                  who: "adder",
                  minutes: 92,
                  a: 0.9241402321495116,
                  b: 0.1318005183711648,
                },
              ],
              seed: 100172,
            },
            "100175": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 15,
                  a: 0.5637267974670976,
                  b: 0.05637782532721758,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 45,
                  a: 0.4256544201634824,
                  b: 0.7678922859486192,
                },
              ],
              seed: 100175,
            },
          } as unknown as Record<string, Chain>
        )[seed]!;
        const { broken, did } = await play(chain);
        if (OUT)
          appendFileSync(
            OUT,
            JSON.stringify({
              seed,
              set: chain.set,
              did,
              profile: chain.profile,
              rule: broken?.rule ?? null,
              op: broken?.op,
            }) + "\n",
          );
        if (!broken) continue;
        const short = await shorten(chain, broken);
        const text = `seed ${seed}, ${chain.set}${chain.profile === "managed" ? ", managed profile" : ""}: ${short.broken.message}\n    ${short.log.join("\n    ")}`;
        if (OUT)
          appendFileSync(
            OUT,
            JSON.stringify({
              seed,
              set: chain.set,
              short: short.chain.steps.map(
                (s) => `${s.who === "owner" ? "" : `${s.who}: `}${s.op}`,
              ),
              rule: short.broken.rule,
              op: short.broken.op,
              plans: chain.plans,
              chain: short.chain,
              detail: short.broken.detail,
              log: short.log,
            }) + "\n",
          );
        found.push(text);
      }
      if (!OUT) expect(found.join("\n\n")).toBe("");
    },
    1_800_000,
  );
});
