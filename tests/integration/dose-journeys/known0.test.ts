/**
 * Random chains of everything a person can do with a dose, over every kind of
 * plan set. No case is listed: after each step the rules below must hold.
 *
 *   named    A dose answered by name is asked for on no surface any more, and
 *            the answer is accepted.
 *   others   An answer to one dose takes no other open dose away.
 *   undo     Taking an answer back brings the dose back, and nothing else.
 *   reminder A dose the list or today asks for has been reminded of.
 *   unnamed  Beside a plan counted from the last dose, a take without a name
 *            is for the nearest open dose, else for the only overdue one.
 *   push     What the other devices are told names no dose that is still open.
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
  calls: [] as { med: string; at: number }[],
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
import { getPrismaClient, truncateAllTables } from "../setup";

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
  ["tap on the row", 5],
  ["skip on the row", 2],
  ["telegram", 4],
  ["telegram skip", 2],
  ["health copy", 4],
  ["take and undo", 5],
  ["skip and undo", 3],
  ["take early", 4],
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
  ["change amount", 2],
  ["add plan", 2],
  ["remove plan", 2],
  ["pause", 2],
  ["resume", 3],
  ["move zone", 2],
  ["snooze", 3],
  ["nightly pass", 2],
  ["wait", 5],
] as const;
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
  const plans = pick(set.sets, next())!;
  const profile = next() < 0.12 ? "managed" : "own";
  const mirrored = next() < 0.35;
  const startHour = pick([7, 8, 9, 10, 13, 20, 22], next())!;
  const length = 2 + Math.floor(next() * 6);
  return withPair({
    seed,
    set: set.name,
    plans,
    profile,
    mirrored,
    startHour,
    startDay: startDayOf(seed),
    steps: Array.from({ length }, () => ({
      op: weighted(mirrored ? OPS_MIRRORED : OPS, next()),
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
}
/** With CHAINS_PAIRS every seed holds the next pair of steps, in the middle. */
function withPair(chain: Chain): Chain {
  if (!process.env.CHAINS_PAIRS) return chain;
  const pair = chain.seed % (OPS.length * OPS.length);
  const ops = [
    OPS[Math.floor(pair / OPS.length)]![0],
    OPS[pair % OPS.length]![0],
  ];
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
  log: string[] = [];
  /** The steps that did something, for what a run covered. */
  did: string[] = [];
  private people = new Map<
    Who,
    { auth: RouteAuth; headers?: Record<string, string> }
  >();
  private key = 0;

  constructor(readonly chain: Chain) {
    this.plans = chain.plans.map((p) => ({ ...p }));
  }

  local(ms: number): string {
    return new Date(ms)
      .toLocaleString("sv-SE", { timeZone: this.tz })
      .slice(5, 16);
  }
  /** Days before the chain begins: every plan gets its first dose in them. */
  private get before(): number {
    return Math.max(1, ...this.chain.plans.map((p) => p.every ?? 1));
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
    // Kept to the plan until the chain begins, so that every plan is settled.
    const first = this.before + 1;
    for (let day = 1; day < first; day++) {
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
          await this.intake("owner", {
            skipped: false,
            takenAt: new Date(this.now).toISOString(),
            scheduledFor: new Date(slot).toISOString(),
          });
        }
      }
    }
    this.clock(
      this.at(first, `${String(this.chain.startHour).padStart(2, "0")}:10`),
    );
    this.settledAt = this.at(first, "00:00");
    this.log.push(`${this.local(this.now)} start`);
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
      text: `list ${listed === null ? "-" : this.local(listed)}, card ${carded === null ? "-" : `${this.local(carded)} ${state}`}, today ${today.map((r) => `${this.local(r.at).slice(6)} ${r.state}`).join(", ") || "-"}`,
    };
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
        this.dayOf(slot) !== this.dayOf(this.now)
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
  }
  heldUntil = 0;
  /** A dose around a move may be asked for in both zones: a known limit. */
  private movedAt = -Infinity;
  private isAroundMove(slot: number): boolean {
    return Math.abs(slot - this.movedAt) <= 1.5 * DAY;
  }

  async step(step: Step): Promise<void> {
    this.clock(this.now + step.minutes * MINUTE);
    const before = await this.look();
    this.checkNamed(before, `${step.op === "wait" ? "wait" : "time"}`);
    this.checkReminder(before, "time");
    const asked = [...before.asked].sort((x, y) => x - y);
    const target = pick(asked, step.a) ?? before.coming[0];
    const rows = await this.entries();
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
    const key = `chain-${this.chain.seed}-${++this.key}`;
    const { op, who } = step;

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
        result = await post({
          skipped: false,
          takenAt: iso(this.now),
          scheduledFor: iso(target),
        });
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
      case "take early":
      case "skip early": {
        // Tomorrow's tablet taken tonight, a weekly one days ahead.
        if (before.next === null || before.next > this.now + 3 * DAY) return;
        named = before.next;
        skipped = op === "skip early";
        result = await post(
          skipped
            ? { skipped: true, scheduledFor: iso(named) }
            : {
                skipped: false,
                takenAt: iso(this.now),
                scheduledFor: iso(named),
              },
        );
        break;
      }
      case "card button":
      case "card skip button": {
        const slot = cardTakeSlot(
          before.card.dose,
          before.card,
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
        result = await post({ skipped: false, takenAt: iso(this.now) });
        break;
      case "skip":
        mayTake = 1;
        result = await post({ skipped: true });
        break;
      case "extra": {
        // People type round times: also the very minute a dose is due.
        const due = step.b < 0.4 ? pick(asked, step.a) : undefined;
        const taken = due ?? this.now;
        result = await post({
          skipped: false,
          takenAt: iso(taken),
          extraDose: true,
        });
        say(`taken ${this.local(taken)}`);
        mayTake = this.plans.length === 1 && this.plans[0]!.every ? 1 : 0;
        break;
      }
      case "batch":
        mayTake = 1;
        result = await batch({
          takenAt: iso(this.now),
          scheduledFor: iso(this.now),
        });
        break;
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
        result = answerOf(
          await this.call(who, statusPOST, {
            method: "POST",
            route: "/api/medications/intake",
            body: {
              intakeId: row.id,
              status: skipped ? "skipped" : "taken",
              ...(!skipped && { takenAt: iso(this.now) }),
            },
          }),
        );
        result.id ??= row.id;
        old.delete(row.id);
        break;
      }
      case "telegram":
      case "telegram skip": {
        if (asked.length === 0 || this.paused) return;
        named = target!;
        skipped = op === "telegram skip";
        const messageId = this.chain.seed * 100 + this.key;
        const clock = this.local(target!).slice(6);
        const schedule = await this.prisma.medicationSchedule.findFirst({
          where: {
            medicationId: this.medicationId,
            timesOfDay: { has: clock },
          },
        });
        if (!schedule) return;
        const tap = {
          chatId: "chain",
          messageId,
          dose: {
            date: new Date(target!)
              .toLocaleString("sv-SE", { timeZone: this.tz })
              .slice(0, 10),
            timeOfDay: clock,
          },
        };
        await this.prisma.telegramReminderMessage
          .create({
            data: {
              recipientUserId: this.userId,
              medicationId: this.medicationId,
              scheduleId: schedule.id,
              chatId: "chain",
              messageId,
              phase: "GREEN",
              date: new Date(target!)
                .toLocaleString("sv-SE", { timeZone: this.tz })
                .slice(0, 10),
              timeOfDay: clock,
            },
          })
          .catch(() => null);
        if (skipped) {
          const answer = (await markMedicationSkipped({
            userId: this.userId,
            userTz: this.tz,
            medicationId: this.medicationId,
            ...tap,
            tap,
          } as never)) as unknown;
          const taken =
            answer !== null && typeof answer === "object" && "slot" in answer
              ? (answer as { before?: { takenAt: Date | null } | null }).before
                  ?.takenAt
              : null;
          result = {
            status: answer === null ? 422 : 200,
            id: null,
            already: answer === "alreadyTaken" || Boolean(taken),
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
        if (r.status < 300)
          for (const [slot, by] of this.answered)
            if (gone.some((e) => e.id === by.entry)) this.answered.delete(slot);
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
      case "change amount":
      case "add plan":
      case "remove plan": {
        if (who !== "owner" && who !== "manager") return;
        const plans = this.plans.map((p) => ({ ...p, times: [...p.times] }));
        const at = Math.floor(step.a * plans.length);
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
          plans[at]!.times.sort();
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
        if (op === "change amount")
          plans[at]!.units = (plans[at]!.units ?? 1) + 1;
        if (op === "add plan") {
          if (plans.length > 3) return;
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
        }
        if (op === "remove plan") {
          if (plans.filter((p) => !p.asNeeded).length < 2) return;
          plans.splice(at, 1);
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
                  q.times.join() === p.times.join(),
              ),
            )
            .flatMap((p) => p.times),
        );
        const hadOne = this.plans.length === 1;
        this.plans = plans;
        this.settledAt = this.now;
        const after = await this.look();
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
        for (const slot of after.asked)
          if (
            !before.asked.has(slot) &&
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
      `${named === null ? "" : `the dose of ${this.local(named)} `}-> ${result.status}${written ? `, on ${this.local(+written.scheduledFor)}` : ""}${result.already ? " already taken" : ""}${result.status >= 300 ? ` ${result.error}` : ""}`,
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
    if (result.status >= 300) return;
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
    await this.releaseRolling();
    this.checkNamed(after, op);
    this.checkOthers(before, after, named, mayTake, op);
    if (
      CHECKS_UNNAMED &&
      (op === "take" || op === "batch") &&
      !result.already
    ) {
      const meant = this.meantBy(before, rows);
      // A fixed dose of another day goes first while its window is open.
      const on = written && +written.scheduledFor;
      const isOnFixed =
        on !== null &&
        on < this.now &&
        on !== +(written?.takenAt ?? 0) &&
        !this.isRolling(on);
      if (meant !== null && !isOnFixed && after.asked.has(meant)) {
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
  /** What the web's entry form fills in for a take, with its own reads. */
  private async fillForm(who: Who, taken: number, chosenAt?: number) {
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
  await world.open();
  try {
    for (const step of chain.steps) await world.step(step);
    await world.step({ op: "wait", who: "owner", minutes: 30, a: 0, b: 0 });
  } catch (error) {
    if (error instanceof Broken)
      return { broken: error, log: world.log, did: world.did };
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
const OUT = "journeys-out/known-all-0.jsonl";
const ONLY = process.env.CHAINS_SET;
/** A list of seeds, instead of a range. */
const SEEDS =
  "100000,100003,100006,100009,100012,100015,100018,100021,100024,100027,100030,100033,100036,100039,100042,100045,100048,100051,100054,100057,100060,100063,100066,100069,100072,100075,100078,100081,100084,100087,100090,100093,100096,100099,100102,100105,100108,100111,100114,100117,100120,100123,100126,100129,100132,100135,100138,100141,100144,100147,100150,100153,100156,100159,100177,100180,100183,100186,100189,100192,100195,100198,100201,100204,100207,100210,100213,100216,100219,100222,100225,100228,100231,100234,100237,100240,100243,100246,100249,100252,100255,100258,100261,100264,100267,100270,100273,100276,100279,100282,100285,100288,100291,100294,100297,100300,100303,100306,100309,100312,100315,100318,100321,100324,100327,100330,100333,100336,100339,100342,100345,100348,100351,100354,100357,100360,100363,100366,100369,100372,100375,100378,100381,100384,100387,100390,100393,100396,100399,100402,100405,100408,100411,100414,100417,100420,100423,100426,100429,100432,100435,100438,100441,100444,100447,100450,100453,100456,100459,100462,100465,100468,100471,100474,100477,100480,100483,100486,100489,100492,100495,100498,100501,100504,100507,100510,100513,100516,100519,100522,100525,100528,100531,100534,100537,100540,100543,100546,100549,100552,100555,100558,100561,100564,100567,100570,100573,100576"
    .split(",")
    .map(Number);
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
            "100000": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 7,
                  a: 0.45666004065424204,
                  b: 0.6760100249666721,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 15,
                  a: 0.22473669261671603,
                  b: 0.3892407969105989,
                },
              ],
              seed: 100000,
            },
            "100003": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 90,
                  a: 0.31352249765768647,
                  b: 0.1986855568829924,
                },
              ],
              seed: 100003,
            },
            "100006": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1170,
                  a: 0.09894997742958367,
                  b: 0.5564734183717519,
                },
              ],
              seed: 100006,
            },
            "100009": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 290,
                  a: 0.2394847113173455,
                  b: 0.20947951613925397,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 200,
                  a: 0.40313248871825635,
                  b: 0.20316029409877956,
                },
              ],
              seed: 100009,
            },
            "100012": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 20,
                  a: 0.1957764073740691,
                  b: 0.13066803221590817,
                },
              ],
              seed: 100012,
            },
            "100015": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1440,
                  a: 0.06457699299789965,
                  b: 0.4801601429935545,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 1162,
                  a: 0.5271672932431102,
                  b: 0.4207866075448692,
                },
              ],
              seed: 100015,
            },
            "100018": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 482,
                  a: 0.8454884416423738,
                  b: 0.3256340802181512,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 200,
                  a: 0.8647051567677408,
                  b: 0.5940262703225017,
                },
              ],
              seed: 100018,
            },
            "100021": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 135,
                  a: 0.9649274488911033,
                  b: 0.28455924172885716,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 0,
                  a: 0.8425488141365349,
                  b: 0.08081647683866322,
                },
              ],
              seed: 100021,
            },
            "100024": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 740,
                  a: 0.8402733949478716,
                  b: 0.06798979314044118,
                },
              ],
              seed: 100024,
            },
            "100027": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 135,
                  a: 0.3120067205745727,
                  b: 0.9421606082469225,
                },
              ],
              seed: 100027,
            },
            "100030": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1487,
                  a: 0.5359175023622811,
                  b: 0.11610193201340735,
                },
              ],
              seed: 100030,
            },
            "100033": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 90,
                  a: 0.5819676022510976,
                  b: 0.1314488397911191,
                },
              ],
              seed: 100033,
            },
            "100036": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 90,
                  a: 0.9659948013722897,
                  b: 0.8047088612802327,
                },
              ],
              seed: 100036,
            },
            "100039": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 135,
                  a: 0.021191030275076628,
                  b: 0.16324408701620996,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 0,
                  a: 0.4245882269460708,
                  b: 0.5042455408256501,
                },
              ],
              seed: 100039,
            },
            "100042": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 135,
                  a: 0.18859469960443676,
                  b: 0.21655307710170746,
                },
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 0,
                  a: 0.1814437983557582,
                  b: 0.8910724094603211,
                },
              ],
              seed: 100042,
            },
            "100045": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.4366180901415646,
                  b: 0.5058930220548064,
                },
              ],
              seed: 100045,
            },
            "100048": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 47,
                  a: 0.7573907128535211,
                  b: 0.09474787046201527,
                },
                {
                  op: "edit time a lot",
                  who: "owner",
                  minutes: 1440,
                  a: 0.8756233148742467,
                  b: 0.6090027834288776,
                },
              ],
              seed: 100048,
            },
            "100051": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1532,
                  a: 0.48391528869979084,
                  b: 0.25574431335553527,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 480,
                  a: 0.2412526048719883,
                  b: 0.24489249289035797,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2,
                  a: 0.9942707330919802,
                  b: 0.14119813288562,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 480,
                  a: 0.7876044493168592,
                  b: 0.20503740548156202,
                },
              ],
              seed: 100051,
            },
            "100054": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 0,
                  a: 0.20722966571338475,
                  b: 0.2179508558474481,
                },
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 15,
                  a: 0.03975912369787693,
                  b: 0.4018550533801317,
                },
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 54,
                  a: 0.09138155961409211,
                  b: 0.25915791699662805,
                },
              ],
              seed: 100054,
            },
            "100057": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 7,
                  a: 0.8570643456187099,
                  b: 0.886210689553991,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.7962009459733963,
                  b: 0.5265345715451986,
                },
              ],
              seed: 100057,
            },
            "100060": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 90,
                  a: 0.6997370838653296,
                  b: 0.03460849076509476,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 2,
                  a: 0.19987536477856338,
                  b: 0.0933593949303031,
                },
              ],
              seed: 100060,
            },
            "100063": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 15,
                  a: 0.09144106321036816,
                  b: 0.33719314890913665,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.2052896013483405,
                  b: 0.44411639240570366,
                },
              ],
              seed: 100063,
            },
            "100066": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 45,
                  a: 0.41392867313697934,
                  b: 0.356575918616727,
                },
              ],
              seed: 100066,
            },
            "100069": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take early",
                  who: "owner",
                  minutes: 270,
                  a: 0.5130241555161774,
                  b: 0.4220786860678345,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.6698622570838779,
                  b: 0.09803030756302178,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 15,
                  a: 0.08064319635741413,
                  b: 0.001119733788073063,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.5231962213292718,
                  b: 0.9919251492246985,
                },
              ],
              seed: 100069,
            },
            "100072": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 15,
                  a: 0.9175206129439175,
                  b: 0.39266035216860473,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 1442,
                  a: 0.40980030968785286,
                  b: 0.817150995368138,
                },
              ],
              seed: 100072,
            },
            "100075": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.2632932385895401,
                  b: 0.45455578016117215,
                },
              ],
              seed: 100075,
            },
            "100078": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 480,
                  a: 0.9046948112081736,
                  b: 0.02867123717442155,
                },
              ],
              seed: 100078,
            },
            "100081": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 17,
                  a: 0.13787490618415177,
                  b: 0.15137223922647536,
                },
              ],
              seed: 100081,
            },
            "100084": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1455,
                  a: 0.8367531828116626,
                  b: 0.42792119621299207,
                },
              ],
              seed: 100084,
            },
            "100087": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1445,
                  a: 0.8093508400488645,
                  b: 0.42874435149133205,
                },
              ],
              seed: 100087,
            },
            "100090": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1455,
                  a: 0.2052896013483405,
                  b: 0.44411639240570366,
                },
              ],
              seed: 100090,
            },
            "100093": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 200,
                  a: 0.8874605817254633,
                  b: 0.8825029642321169,
                },
              ],
              seed: 100093,
            },
            "100096": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1442,
                  a: 0.4862126826774329,
                  b: 0.2591672232374549,
                },
              ],
              seed: 100096,
            },
            "100099": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.26209014328196645,
                  b: 0.4414129371289164,
                },
              ],
              seed: 100099,
            },
            "100102": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 245,
                  a: 0.2430741465650499,
                  b: 0.8429011320695281,
                },
              ],
              seed: 100102,
            },
            "100105": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 5,
                  a: 0.7623026922810823,
                  b: 0.4874233715236187,
                },
              ],
              seed: 100105,
            },
            "100108": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 15,
                  a: 0.926167520461604,
                  b: 0.1484710534568876,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 2210,
                  a: 0.4357713065110147,
                  b: 0.6157389441505075,
                },
              ],
              seed: 100108,
            },
            "100111": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 480,
                  a: 0.36501868395134807,
                  b: 0.741667412687093,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.588921919465065,
                  b: 0.39635353651829064,
                },
              ],
              seed: 100111,
            },
            "100114": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 740,
                  a: 0.8402733949478716,
                  b: 0.06798979314044118,
                },
              ],
              seed: 100114,
            },
            "100117": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 2,
                  a: 0.2797960634343326,
                  b: 0.49445476406253874,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 5,
                  a: 0.21639985591173172,
                  b: 0.5320794060826302,
                },
              ],
              seed: 100117,
            },
            "100120": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-31",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.06494209915399551,
                  b: 0.16925680870190263,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 495,
                  a: 0.7486148423049599,
                  b: 0.06143963825888932,
                },
              ],
              seed: 100120,
            },
            "100123": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 15,
                  a: 0.14072778075933456,
                  b: 0.5110235821921378,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 5,
                  a: 0.9104345426894724,
                  b: 0.49670959915965796,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 45,
                  a: 0.2751047587953508,
                  b: 0.17354459292255342,
                },
              ],
              seed: 100123,
            },
            "100126": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 45,
                  a: 0.4813451520167291,
                  b: 0.5614487275015563,
                },
              ],
              seed: 100126,
            },
            "100129": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 94,
                  a: 0.33871480310335755,
                  b: 0.3036199153866619,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 45,
                  a: 0.6292713498696685,
                  b: 0.7937643085606396,
                },
              ],
              seed: 100129,
            },
            "100132": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 15,
                  a: 0.5084349249955267,
                  b: 0.954429705394432,
                },
              ],
              seed: 100132,
            },
            "100135": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-31",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.06494209915399551,
                  b: 0.16925680870190263,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 495,
                  a: 0.7486148423049599,
                  b: 0.06143963825888932,
                },
              ],
              seed: 100135,
            },
            "100138": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 2,
                  a: 0.830594474915415,
                  b: 0.13233729172497988,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 45,
                  a: 0.47097700368613005,
                  b: 0.6221676343120635,
                },
              ],
              seed: 100138,
            },
            "100141": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 60,
                  a: 0.6064537735655904,
                  b: 0.8328758429270238,
                },
              ],
              seed: 100141,
            },
            "100144": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 150,
                  a: 0.6763472403399646,
                  b: 0.9591194817330688,
                },
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 1640,
                  a: 0.9659857572987676,
                  b: 0.10248065972700715,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 0,
                  a: 0.7662818075623363,
                  b: 0.053474501706659794,
                },
              ],
              seed: 100144,
            },
            "100147": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 15,
                  a: 0.7516345344483852,
                  b: 0.83246865356341,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 15,
                  a: 0.22697326634079218,
                  b: 0.5395716468337923,
                },
              ],
              seed: 100147,
            },
            "100150": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1845,
                  a: 0.6139789784792811,
                  b: 0.40774655155837536,
                },
              ],
              seed: 100150,
            },
            "100153": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 200,
                  a: 0.9576769080013037,
                  b: 0.3554834593087435,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 695,
                  a: 0.7780145739670843,
                  b: 0.5261690733022988,
                },
              ],
              seed: 100153,
            },
            "100156": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 2985,
                  a: 0.18192870821803808,
                  b: 0.14108780911192298,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 15,
                  a: 0.12449572561308742,
                  b: 0.9560735288541764,
                },
              ],
              seed: 100156,
            },
            "100159": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 65,
                  a: 0.1410825806669891,
                  b: 0.9201405602507293,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 60,
                  a: 0.7808849136345088,
                  b: 0.45223527564667165,
                },
              ],
              seed: 100159,
            },
            "100177": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 495,
                  a: 0.8526920590084046,
                  b: 0.7840019434224814,
                },
              ],
              seed: 100177,
            },
            "100180": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 15,
                  a: 0.3053601940628141,
                  b: 0.3696884678211063,
                },
              ],
              seed: 100180,
            },
            "100183": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 92,
                  a: 0.18264442565850914,
                  b: 0.9220391260460019,
                },
              ],
              seed: 100183,
            },
            "100186": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card button",
                  who: "manager",
                  minutes: 200,
                  a: 0.9625249051023275,
                  b: 0.10384576255455613,
                },
              ],
              seed: 100186,
            },
            "100189": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 60,
                  a: 0.3779232809320092,
                  b: 0.8428487747441977,
                },
              ],
              seed: 100189,
            },
            "100192": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 135,
                  a: 0.11945841112174094,
                  b: 0.0944908638484776,
                },
              ],
              seed: 100192,
            },
            "100195": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.9516266675200313,
                  b: 0.005743647692725062,
                },
              ],
              seed: 100195,
            },
            "100198": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 575,
                  a: 0.28332240227609873,
                  b: 0.9013981122989208,
                },
              ],
              seed: 100198,
            },
            "100201": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 5,
                  a: 0.5281699786428362,
                  b: 0.1954445221927017,
                },
              ],
              seed: 100201,
            },
            "100204": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 2970,
                  a: 0.37111368146725,
                  b: 0.6854165426921099,
                },
              ],
              seed: 100204,
            },
            "100207": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 47,
                  a: 0.6336613828316331,
                  b: 0.5914663525763899,
                },
              ],
              seed: 100207,
            },
            "100210": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 205,
                  a: 0.14104934060014784,
                  b: 0.8888544272631407,
                },
              ],
              seed: 100210,
            },
            "100213": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "web form",
                  who: "adder",
                  minutes: 1444,
                  a: 0.35950545221567154,
                  b: 0.9923386382870376,
                },
              ],
              seed: 100213,
            },
            "100216": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 570,
                  a: 0.26404764712788165,
                  b: 0.6450328684877604,
                },
              ],
              seed: 100216,
            },
            "100219": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 45,
                  a: 0.385376205900684,
                  b: 0.2214548997581005,
                },
              ],
              seed: 100219,
            },
            "100222": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 312,
                  a: 0.7310164412483573,
                  b: 0.19221375277265906,
                },
              ],
              seed: 100222,
            },
            "100225": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "delete",
                  who: "owner",
                  minutes: 17,
                  a: 0.14596349536441267,
                  b: 0.2541694287210703,
                },
              ],
              seed: 100225,
            },
            "100228": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 1535,
                  a: 0.6444753296673298,
                  b: 0.9006059512030333,
                },
              ],
              seed: 100228,
            },
            "100231": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 0,
                  a: 0.11164725269190967,
                  b: 0.7307065706700087,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 297,
                  a: 0.2845910796895623,
                  b: 0.8333413696382195,
                },
              ],
              seed: 100231,
            },
            "100234": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "reader",
                  minutes: 15,
                  a: 0.09420819068327546,
                  b: 0.7797585555817932,
                },
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 1455,
                  a: 0.8952696423511952,
                  b: 0.8715123424772173,
                },
              ],
              seed: 100234,
            },
            "100237": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 0,
                  a: 0.2114783797878772,
                  b: 0.3352388225030154,
                },
              ],
              seed: 100237,
            },
            "100240": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 195,
                  a: 0.2336503134574741,
                  b: 0.33946146513335407,
                },
              ],
              seed: 100240,
            },
            "100243": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1530,
                  a: 0.9001086892094463,
                  b: 0.5506686826702207,
                },
              ],
              seed: 100243,
            },
            "100246": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card skip button",
                  who: "owner",
                  minutes: 1860,
                  a: 0.8835534525569528,
                  b: 0.5378689891658723,
                },
              ],
              seed: 100246,
            },
            "100249": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 0,
                  a: 0.8950328677892685,
                  b: 0.14765484165400267,
                },
              ],
              seed: 100249,
            },
            "100252": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1462,
                  a: 0.8412034104112536,
                  b: 0.4467072654515505,
                },
              ],
              seed: 100252,
            },
            "100255": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1440,
                  a: 0.5298296208493412,
                  b: 0.5359775237739086,
                },
              ],
              seed: 100255,
            },
            "100258": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 50,
                  a: 0.8069458983372897,
                  b: 0.6041350706946105,
                },
              ],
              seed: 100258,
            },
            "100261": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "telegram skip",
                  who: "adder",
                  minutes: 45,
                  a: 0.9794290331192315,
                  b: 0.6545144263654947,
                },
              ],
              seed: 100261,
            },
            "100264": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-10-24",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 200,
                  a: 0.4488315861672163,
                  b: 0.4837581245228648,
                },
              ],
              seed: 100264,
            },
            "100267": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card skip button",
                  who: "manager",
                  minutes: 2,
                  a: 0.37832685257308185,
                  b: 0.1493929724674672,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 15,
                  a: 0.9397598069626838,
                  b: 0.01630520704202354,
                },
              ],
              seed: 100267,
            },
            "100270": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 0,
                  a: 0.32277604890987277,
                  b: 0.8950070275459439,
                },
              ],
              seed: 100270,
            },
            "100273": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 1685,
                  a: 0.7553403514903039,
                  b: 0.6467100135050714,
                },
              ],
              seed: 100273,
            },
            "100276": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form for earlier",
                  who: "manager",
                  minutes: 2,
                  a: 0.10703223966993392,
                  b: 0.3955310289748013,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 480,
                  a: 0.7560266458895057,
                  b: 0.46599430381320417,
                },
              ],
              seed: 100276,
            },
            "100279": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 180,
                  a: 0.8885674653574824,
                  b: 0.03286206442862749,
                },
              ],
              seed: 100279,
            },
            "100282": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.8619742526207119,
                  b: 0.38298499933443964,
                },
              ],
              seed: 100282,
            },
            "100285": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 1442,
                  a: 0.7004587170667946,
                  b: 0.9916779717896134,
                },
              ],
              seed: 100285,
            },
            "100288": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "batch named",
                  who: "manager",
                  minutes: 20,
                  a: 0.6735133479814976,
                  b: 0.19332857057452202,
                },
              ],
              seed: 100288,
            },
            "100291": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 1440,
                  a: 0.832196191418916,
                  b: 0.06536765838973224,
                },
              ],
              seed: 100291,
            },
            "100294": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 235,
                  a: 0.1985075925476849,
                  b: 0.8414968936704099,
                },
              ],
              seed: 100294,
            },
            "100297": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 94,
                  a: 0.584616995183751,
                  b: 0.8450209400616586,
                },
              ],
              seed: 100297,
            },
            "100300": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip",
                  who: "adder",
                  minutes: 15,
                  a: 0.897215407108888,
                  b: 0.06241766782477498,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 90,
                  a: 0.08378863451071084,
                  b: 0.43172049429267645,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 492,
                  a: 0.2737058608327061,
                  b: 0.9357153596356511,
                },
              ],
              seed: 100300,
            },
            "100303": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 45,
                  a: 0.7252229950390756,
                  b: 0.3170092438813299,
                },
              ],
              seed: 100303,
            },
            "100306": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 7,
                  a: 0.6771515279542655,
                  b: 0.0392307061702013,
                },
              ],
              seed: 100306,
            },
            "100309": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 125,
                  a: 0.22793633141554892,
                  b: 0.07999426429159939,
                },
              ],
              seed: 100309,
            },
            "100312": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 572,
                  a: 0.7909047650173306,
                  b: 0.385498987743631,
                },
              ],
              seed: 100312,
            },
            "100315": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "managed",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 1450,
                  a: 0.10642123315483332,
                  b: 0.005591167835518718,
                },
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 90,
                  a: 0.9952593622729182,
                  b: 0.2850320776924491,
                },
              ],
              seed: 100315,
            },
            "100318": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1440,
                  a: 0.37409279285930097,
                  b: 0.09557469468563795,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.758113834541291,
                  b: 0.037697471445426345,
                },
              ],
              seed: 100318,
            },
            "100321": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 480,
                  a: 0.6079932828433812,
                  b: 0.5462057054974139,
                },
              ],
              seed: 100321,
            },
            "100324": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "tap on the row",
                  who: "manager",
                  minutes: 45,
                  a: 0.7550637638196349,
                  b: 0.9851206699386239,
                },
              ],
              seed: 100324,
            },
            "100327": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 215,
                  a: 0.95123305125162,
                  b: 0.039803302148357034,
                },
              ],
              seed: 100327,
            },
            "100330": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 92,
                  a: 0.6499383829068393,
                  b: 0.3251801338046789,
                },
              ],
              seed: 100330,
            },
            "100333": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 485,
                  a: 0.8053332946728915,
                  b: 0.045660204254090786,
                },
              ],
              seed: 100333,
            },
            "100336": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 662,
                  a: 0.0388891885522753,
                  b: 0.1978697287850082,
                },
              ],
              seed: 100336,
            },
            "100339": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 495,
                  a: 0.25949448393657804,
                  b: 0.1436925616580993,
                },
              ],
              seed: 100339,
            },
            "100342": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 1500,
                  a: 0.897007112391293,
                  b: 0.07009937707334757,
                },
              ],
              seed: 100342,
            },
            "100345": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 90,
                  a: 0.04036044795066118,
                  b: 0.8703707458917052,
                },
              ],
              seed: 100345,
            },
            "100348": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 17,
                  a: 0.48301544692367315,
                  b: 0.2902763355523348,
                },
              ],
              seed: 100348,
            },
            "100351": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "telegram skip",
                  who: "adder",
                  minutes: 3455,
                  a: 0.5422376790083945,
                  b: 0.5338024888187647,
                },
              ],
              seed: 100351,
            },
            "100354": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 0,
                  a: 0.11164725269190967,
                  b: 0.7307065706700087,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 97,
                  a: 0.7706584965344518,
                  b: 0.8135973091702908,
                },
              ],
              seed: 100354,
            },
            "100357": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 2,
                  a: 0.7660145147237927,
                  b: 0.4223222644068301,
                },
              ],
              seed: 100357,
            },
            "100360": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1515,
                  a: 0.6958078327588737,
                  b: 0.13215538719668984,
                },
              ],
              seed: 100360,
            },
            "100363": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 570,
                  a: 0.9541006817016751,
                  b: 0.2851916898507625,
                },
              ],
              seed: 100363,
            },
            "100366": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1935,
                  a: 0.6404960330110043,
                  b: 0.11582064349204302,
                },
              ],
              seed: 100366,
            },
            "100369": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1440,
                  a: 0.5778826524037868,
                  b: 0.5875887600705028,
                },
              ],
              seed: 100369,
            },
            "100372": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 1447,
                  a: 0.5650403979234397,
                  b: 0.7218929196242243,
                },
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 2,
                  a: 0.5812018380966038,
                  b: 0.6658254300709814,
                },
              ],
              seed: 100372,
            },
            "100375": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 7,
                  a: 0.19843169604428113,
                  b: 0.2952119775582105,
                },
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 1440,
                  a: 0.2723028906621039,
                  b: 0.8365937597118318,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 2,
                  a: 0.04181959037669003,
                  b: 0.04331376845948398,
                },
              ],
              seed: 100375,
            },
            "100378": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 137,
                  a: 0.1553406857419759,
                  b: 0.9480013167485595,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 480,
                  a: 0.7200276213698089,
                  b: 0.18282605917192996,
                },
              ],
              seed: 100378,
            },
            "100381": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "managed",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 90,
                  a: 0.5236961129121482,
                  b: 0.5679724016226828,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 405,
                  a: 0.4823245785664767,
                  b: 0.3484901946503669,
                },
              ],
              seed: 100381,
            },
            "100384": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "range of past days",
                  who: "owner",
                  minutes: 482,
                  a: 0.7728765124920756,
                  b: 0.9138936398085207,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 47,
                  a: 0.9254776088055223,
                  b: 0.5805971664376557,
                },
              ],
              seed: 100384,
            },
            "100387": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 2,
                  a: 0.8079287339933217,
                  b: 0.1974096237681806,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 295,
                  a: 0.861790859606117,
                  b: 0.7837159631308168,
                },
              ],
              seed: 100387,
            },
            "100390": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.3927149230148643,
                  b: 0.21556749241426587,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 202,
                  a: 0.2650554839055985,
                  b: 0.8486482368316501,
                },
              ],
              seed: 100390,
            },
            "100393": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 5,
                  a: 0.961096778512001,
                  b: 0.7198431717697531,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 22,
                  a: 0.7790636054705828,
                  b: 0.8990998931694776,
                },
              ],
              seed: 100393,
            },
            "100396": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 2025,
                  a: 0.1363852364011109,
                  b: 0.6619054335169494,
                },
              ],
              seed: 100396,
            },
            "100399": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 685,
                  a: 0.9700769395567477,
                  b: 0.9576573120430112,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 2,
                  a: 0.11815161583945155,
                  b: 0.5020872734021395,
                },
              ],
              seed: 100399,
            },
            "100402": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 1455,
                  a: 0.3358023944310844,
                  b: 0.6036530586425215,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 202,
                  a: 0.5920361212920398,
                  b: 0.14179061213508248,
                },
              ],
              seed: 100402,
            },
            "100405": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 2010,
                  a: 0.020962756127119064,
                  b: 0.336829048814252,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 90,
                  a: 0.3670027272310108,
                  b: 0.05886098695918918,
                },
              ],
              seed: 100405,
            },
            "100408": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "skip and undo",
                  who: "manager",
                  minutes: 1550,
                  a: 0.0893546452280134,
                  b: 0.9837442715652287,
                },
              ],
              seed: 100408,
            },
            "100411": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "pause",
                  who: "owner",
                  minutes: 2,
                  a: 0.061646761605516076,
                  b: 0.6262095042038709,
                },
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 5,
                  a: 0.42953089834190905,
                  b: 0.5878717137966305,
                },
              ],
              seed: 100411,
            },
            "100414": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 200,
                  a: 0.8857250013388693,
                  b: 0.06341379485093057,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 5,
                  a: 0.9055191036313772,
                  b: 0.47091810614801943,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 0,
                  a: 0.2596873757429421,
                  b: 0.1642902186140418,
                },
              ],
              seed: 100414,
            },
            "100417": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 1442,
                  a: 0.2914964079391211,
                  b: 0.8825428930576891,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 1440,
                  a: 0.3778489998076111,
                  b: 0.9687826298177242,
                },
              ],
              seed: 100417,
            },
            "100420": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take all due",
                  who: "manager",
                  minutes: 1644,
                  a: 0.5458894921466708,
                  b: 0.7142571837175637,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 45,
                  a: 0.32369616255164146,
                  b: 0.6900190247688442,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 90,
                  a: 0.7000704815145582,
                  b: 0.41114335833117366,
                },
              ],
              seed: 100420,
            },
            "100423": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take and undo",
                  who: "manager",
                  minutes: 1550,
                  a: 0.0893546452280134,
                  b: 0.9837442715652287,
                },
              ],
              seed: 100423,
            },
            "100426": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 90,
                  a: 0.9600623762235045,
                  b: 0.05803830223158002,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 620,
                  a: 0.9168563848361373,
                  b: 0.22301045758649707,
                },
              ],
              seed: 100426,
            },
            "100429": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "tap on the row",
                  who: "adder",
                  minutes: 45,
                  a: 0.9794290331192315,
                  b: 0.6545144263654947,
                },
                {
                  op: "change time",
                  who: "owner",
                  minutes: 152,
                  a: 0.440986268222332,
                  b: 0.018932792358100414,
                },
              ],
              seed: 100429,
            },
            "100432": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "web form",
                  who: "manager",
                  minutes: 60,
                  a: 0.3438550070859492,
                  b: 0.00801991717889905,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.5683262955863029,
                  b: 0.3142317261081189,
                },
              ],
              seed: 100432,
            },
            "100435": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 90,
                  a: 0.31729553174227476,
                  b: 0.1258336405735463,
                },
                {
                  op: "edit time a little",
                  who: "manager",
                  minutes: 49,
                  a: 0.09301524958573282,
                  b: 0.46331204613670707,
                },
              ],
              seed: 100435,
            },
            "100438": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip on the row",
                  who: "owner",
                  minutes: 90,
                  a: 0.5254513956606388,
                  b: 0.7802950385957956,
                },
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 2,
                  a: 0.3446097653359175,
                  b: 0.21034702728502452,
                },
              ],
              seed: 100438,
            },
            "100441": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 45,
                  a: 0.4553063262719661,
                  b: 0.9125396597664803,
                },
                {
                  op: "take early",
                  who: "owner",
                  minutes: 90,
                  a: 0.4953045074362308,
                  b: 0.2081476878374815,
                },
              ],
              seed: 100441,
            },
            "100444": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 265,
                  a: 0.33425435796380043,
                  b: 0.09307148330844939,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 95,
                  a: 0.7237497873138636,
                  b: 0.8082655388861895,
                },
              ],
              seed: 100444,
            },
            "100447": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 485,
                  a: 0.37772122607566416,
                  b: 0.39961376995779574,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 5,
                  a: 0.5663698229473084,
                  b: 0.31145098246634007,
                },
              ],
              seed: 100447,
            },
            "100450": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "managed",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 575,
                  a: 0.1829943908378482,
                  b: 0.013453738298267126,
                },
                {
                  op: "take early",
                  who: "owner",
                  minutes: 5,
                  a: 0.8550771870650351,
                  b: 0.08717017318122089,
                },
              ],
              seed: 100450,
            },
            "100453": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 20,
                  a: 0.9948089998215437,
                  b: 0.404622180853039,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 5,
                  a: 0.8489418949466199,
                  b: 0.49127472029067576,
                },
              ],
              seed: 100453,
            },
            "100456": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form for earlier",
                  who: "manager",
                  minutes: 2,
                  a: 0.10703223966993392,
                  b: 0.3955310289748013,
                },
                {
                  op: "web form for earlier",
                  who: "manager",
                  minutes: 960,
                  a: 0.5443340593483299,
                  b: 0.15385123202577233,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 0,
                  a: 0.7560266458895057,
                  b: 0.46599430381320417,
                },
              ],
              seed: 100456,
            },
            "100459": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 0,
                  a: 0.5521780280396342,
                  b: 0.49739003949798644,
                },
                {
                  op: "add plan",
                  who: "manager",
                  minutes: 45,
                  a: 0.8969813929870725,
                  b: 0.038074779557064176,
                },
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 1440,
                  a: 0.023002130212262273,
                  b: 0.037744872039183974,
                },
              ],
              seed: 100459,
            },
            "100462": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 200,
                  a: 0.12108897510915995,
                  b: 0.5445570212323219,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.07219693507067859,
                  b: 0.7995154687669128,
                },
              ],
              seed: 100462,
            },
            "100465": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 0,
                  a: 0.7516866754740477,
                  b: 0.22817442286759615,
                },
              ],
              seed: 100465,
            },
            "100468": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-29",
              steps: [],
              seed: 100468,
            },
            "100471": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 775,
                  a: 0.47446591034531593,
                  b: 0.8781325505115092,
                },
              ],
              seed: 100471,
            },
            "100474": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 1575,
                  a: 0.11945841112174094,
                  b: 0.0944908638484776,
                },
              ],
              seed: 100474,
            },
            "100477": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 429,
                  a: 0.3589593078941107,
                  b: 0.7194160723593086,
                },
              ],
              seed: 100477,
            },
            "100480": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 95,
                  a: 0.28292435593903065,
                  b: 0.11945088533684611,
                },
              ],
              seed: 100480,
            },
            "100483": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 572,
                  a: 0.719293653499335,
                  b: 0.2958504483103752,
                },
              ],
              seed: 100483,
            },
            "100486": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 307,
                  a: 0.04128007427789271,
                  b: 0.12809681752696633,
                },
              ],
              seed: 100486,
            },
            "100489": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 572,
                  a: 0.9748151991516352,
                  b: 0.5747462352737784,
                },
              ],
              seed: 100489,
            },
            "100492": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 1635,
                  a: 0.9344843581784517,
                  b: 0.2048698919825256,
                },
              ],
              seed: 100492,
            },
            "100495": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 572,
                  a: 0.4623792602214962,
                  b: 0.5035560124088079,
                },
              ],
              seed: 100495,
            },
            "100498": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 60,
                  a: 0.3491992943454534,
                  b: 0.663125317543745,
                },
              ],
              seed: 100498,
            },
            "100501": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 412,
                  a: 0.5469529810361564,
                  b: 0.8675190526992083,
                },
              ],
              seed: 100501,
            },
            "100504": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 417,
                  a: 0.5309724181424826,
                  b: 0.9698112406767905,
                },
              ],
              seed: 100504,
            },
            "100507": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 2882,
                  a: 0.31783153559081256,
                  b: 0.4637714307755232,
                },
                {
                  op: "web form",
                  who: "adder",
                  minutes: 245,
                  a: 0.23014434915967286,
                  b: 0.7724810370709747,
                },
              ],
              seed: 100507,
            },
            "100510": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 225,
                  a: 0.7581587464082986,
                  b: 0.5735546252690256,
                },
              ],
              seed: 100510,
            },
            "100513": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 915,
                  a: 0.5204601509030908,
                  b: 0.24936796817928553,
                },
              ],
              seed: 100513,
            },
            "100516": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.26681850873865187,
                  b: 0.8300250680185854,
                },
              ],
              seed: 100516,
            },
            "100519": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 90,
                  a: 0.6713795105461031,
                  b: 0.23652430973015726,
                },
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 3170,
                  a: 0.6535564989317209,
                  b: 0.29591648327186704,
                },
              ],
              seed: 100519,
            },
            "100522": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "managed",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 15,
                  a: 0.2197911310940981,
                  b: 0.35354608995839953,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1440,
                  a: 0.003826561151072383,
                  b: 0.35710023483261466,
                },
              ],
              seed: 100522,
            },
            "100525": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 90,
                  a: 0.9600623762235045,
                  b: 0.05803830223158002,
                },
                {
                  op: "extra",
                  who: "adder",
                  minutes: 2060,
                  a: 0.9374055301304907,
                  b: 0.0822870961856097,
                },
              ],
              seed: 100525,
            },
            "100528": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "extra",
                  who: "manager",
                  minutes: 90,
                  a: 0.6041176619473845,
                  b: 0.9486502320505679,
                },
              ],
              seed: 100528,
            },
            "100531": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-25",
              steps: [],
              seed: 100531,
            },
            "100534": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.6674928397405893,
                  b: 0.8172601845581084,
                },
              ],
              seed: 100534,
            },
            "100537": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 487,
                  a: 0.3483128210064024,
                  b: 0.004295947961509228,
                },
              ],
              seed: 100537,
            },
            "100540": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 1920,
                  a: 0.4651139508932829,
                  b: 0.4663721031975001,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 405,
                  a: 0.4305965162348002,
                  b: 0.5629331287927926,
                },
              ],
              seed: 100540,
            },
            "100543": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 500,
                  a: 0.8708180701360106,
                  b: 0.023402670165523887,
                },
              ],
              seed: 100543,
            },
            "100546": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 5,
                  a: 0.07692101993598044,
                  b: 0.1436648815870285,
                },
              ],
              seed: 100546,
            },
            "100549": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 630,
                  a: 0.2458689648192376,
                  b: 0.8540629465132952,
                },
                {
                  op: "card skip button",
                  who: "owner",
                  minutes: 200,
                  a: 0.939111574087292,
                  b: 0.7188906047958881,
                },
              ],
              seed: 100549,
            },
            "100552": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 487,
                  a: 0.25767399719916284,
                  b: 0.0765235684812069,
                },
              ],
              seed: 100552,
            },
            "100555": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 187,
                  a: 0.5996559120249003,
                  b: 0.9823156031779945,
                },
              ],
              seed: 100555,
            },
            "100558": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [],
              seed: 100558,
            },
            "100561": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 1455,
                  a: 0.001858434872701764,
                  b: 0.1068809824064374,
                },
              ],
              seed: 100561,
            },
            "100564": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-10-25",
              steps: [],
              seed: 100564,
            },
            "100567": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-25",
              steps: [],
              seed: 100567,
            },
            "100570": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "adder",
                  minutes: 405,
                  a: 0.0388837328646332,
                  b: 0.614383660024032,
                },
              ],
              seed: 100570,
            },
            "100573": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 0,
                  a: 0.579486736562103,
                  b: 0.7506310287863016,
                },
              ],
              seed: 100573,
            },
            "100576": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 200,
                  a: 0.9953128814231604,
                  b: 0.945231297519058,
                },
              ],
              seed: 100576,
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
