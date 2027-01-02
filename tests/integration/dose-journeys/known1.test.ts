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
const OUT = "journeys-out/known-all-1.jsonl";
const ONLY = process.env.CHAINS_SET;
/** A list of seeds, instead of a range. */
const SEEDS =
  "100001,100004,100007,100010,100013,100016,100019,100022,100025,100028,100031,100034,100037,100040,100043,100046,100049,100052,100055,100058,100061,100064,100067,100070,100073,100076,100079,100082,100085,100088,100091,100094,100097,100100,100103,100106,100109,100112,100115,100118,100121,100124,100127,100130,100133,100136,100139,100142,100145,100148,100151,100154,100157,100160,100178,100181,100184,100187,100190,100193,100196,100199,100202,100205,100208,100211,100214,100217,100220,100223,100226,100229,100232,100235,100238,100241,100244,100247,100250,100253,100256,100259,100262,100265,100268,100271,100274,100277,100280,100283,100286,100289,100292,100295,100298,100301,100304,100307,100310,100313,100316,100319,100322,100325,100328,100331,100334,100337,100340,100343,100346,100349,100352,100355,100358,100361,100364,100367,100370,100373,100376,100379,100382,100385,100388,100391,100394,100397,100400,100403,100406,100409,100412,100415,100418,100421,100424,100427,100430,100433,100436,100439,100442,100445,100448,100451,100454,100457,100460,100463,100466,100469,100472,100475,100478,100481,100484,100487,100490,100493,100496,100499,100502,100505,100508,100511,100514,100517,100520,100523,100526,100529,100532,100535,100538,100541,100544,100547,100550,100553,100556,100559,100562,100565,100568,100571,100574,100577"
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
            "100001": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1485,
                  a: 0.5457791227381676,
                  b: 0.25631961319595575,
                },
              ],
              seed: 100001,
            },
            "100004": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 1440,
                  a: 0.8037776444107294,
                  b: 0.5080410968512297,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 200,
                  a: 0.5811477666720748,
                  b: 0.6611937670968473,
                },
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 180,
                  a: 0.9638816819060594,
                  b: 0.9844022167380899,
                },
              ],
              seed: 100004,
            },
            "100007": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 2,
                  a: 0.8373055916745216,
                  b: 0.5446523290593177,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 200,
                  a: 0.5889939155895263,
                  b: 0.49451576243154705,
                },
              ],
              seed: 100007,
            },
            "100010": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-24",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 15,
                  a: 0.8381385551765561,
                  b: 0.9891388129908592,
                },
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1440,
                  a: 0.4004382183775306,
                  b: 0.67527816304937,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 90,
                  a: 0.1653625986073166,
                  b: 0.08737361500971019,
                },
              ],
              seed: 100010,
            },
            "100013": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 5,
                  a: 0.2524075610563159,
                  b: 0.7914834544062614,
                },
                {
                  op: "move zone",
                  who: "manager",
                  minutes: 15,
                  a: 0.3366233429405838,
                  b: 0.7804470264818519,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 60,
                  a: 0.25649415771476924,
                  b: 0.12569937319494784,
                },
              ],
              seed: 100013,
            },
            "100016": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 50,
                  a: 0.056060724426060915,
                  b: 0.004659779369831085,
                },
                {
                  op: "delete",
                  who: "manager",
                  minutes: 7,
                  a: 0.6779312426224351,
                  b: 0.1069292901083827,
                },
              ],
              seed: 100016,
            },
            "100019": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 1642,
                  a: 0.8392892512492836,
                  b: 0.8622612103354186,
                },
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 1440,
                  a: 0.6886093588545918,
                  b: 0.3788221513386816,
                },
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 0,
                  a: 0.8842990777920932,
                  b: 0.19274905161000788,
                },
              ],
              seed: 100019,
            },
            "100022": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2882,
                  a: 0.06631540972739458,
                  b: 0.3791621900163591,
                },
              ],
              seed: 100022,
            },
            "100025": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1545,
                  a: 0.4481307426467538,
                  b: 0.9802250703796744,
                },
              ],
              seed: 100025,
            },
            "100028": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 5,
                  a: 0.8521932032890618,
                  b: 0.8766295353416353,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 17,
                  a: 0.43886600085534155,
                  b: 0.36375790974125266,
                },
              ],
              seed: 100028,
            },
            "100031": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 15,
                  a: 0.5742969606071711,
                  b: 0.8399552498012781,
                },
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 15,
                  a: 0.5272342562675476,
                  b: 0.060717868618667126,
                },
              ],
              seed: 100031,
            },
            "100034": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1445,
                  a: 0.5280528285074979,
                  b: 0.29923186800442636,
                },
              ],
              seed: 100034,
            },
            "100037": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 1500,
                  a: 0.8959193681366742,
                  b: 0.9457755989860743,
                },
              ],
              seed: 100037,
            },
            "100040": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.7379245534539223,
                  b: 0.29891669331118464,
                },
              ],
              seed: 100040,
            },
            "100043": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1655,
                  a: 0.61072375648655,
                  b: 0.5403679262381047,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 7,
                  a: 0.7356791424099356,
                  b: 0.27933550369925797,
                },
              ],
              seed: 100043,
            },
            "100046": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 1440,
                  a: 0.6849640924483538,
                  b: 0.27966667991131544,
                },
              ],
              seed: 100046,
            },
            "100049": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 587,
                  a: 0.1852026772685349,
                  b: 0.16072175349108875,
                },
              ],
              seed: 100049,
            },
            "100052": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 45,
                  a: 0.23450301308184862,
                  b: 0.24855869519524276,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 17,
                  a: 0.5071725239977241,
                  b: 0.25482857041060925,
                },
              ],
              seed: 100052,
            },
            "100055": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 3097,
                  a: 0.3595137728843838,
                  b: 0.6203451449982822,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 0,
                  a: 0.6535600661300123,
                  b: 0.3824545310344547,
                },
              ],
              seed: 100055,
            },
            "100058": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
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
              seed: 100058,
            },
            "100061": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 480,
                  a: 0.5261210207827389,
                  b: 0.8148759652394801,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 60,
                  a: 0.9086856697686017,
                  b: 0.4672486970666796,
                },
                {
                  op: "change time",
                  who: "owner",
                  minutes: 45,
                  a: 0.4685278341639787,
                  b: 0.3964152184780687,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 0,
                  a: 0.2346342580858618,
                  b: 0.3407784744631499,
                },
              ],
              seed: 100061,
            },
            "100064": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "pause",
                  who: "owner",
                  minutes: 45,
                  a: 0.41770655242726207,
                  b: 0.6607420614454895,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 90,
                  a: 0.034464470110833645,
                  b: 0.8780804965645075,
                },
              ],
              seed: 100064,
            },
            "100067": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 90,
                  a: 0.5314259792212397,
                  b: 0.8505751236807555,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 2,
                  a: 0.9833253503311425,
                  b: 0.23964993935078382,
                },
              ],
              seed: 100067,
            },
            "100070": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 200,
                  a: 0.8641334068961442,
                  b: 0.8891136208549142,
                },
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 495,
                  a: 0.14744288218207657,
                  b: 0.04733024421148002,
                },
              ],
              seed: 100070,
            },
            "100073": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "range of past days",
                  who: "owner",
                  minutes: 2925,
                  a: 0.11051699286326766,
                  b: 0.570841827429831,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 15,
                  a: 0.7374458608683199,
                  b: 0.04729709681123495,
                },
              ],
              seed: 100073,
            },
            "100076": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip",
                  who: "manager",
                  minutes: 45,
                  a: 0.22710705362260342,
                  b: 0.7820181269198656,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.0645364464726299,
                  b: 0.4726651671808213,
                },
              ],
              seed: 100076,
            },
            "100079": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take early",
                  who: "owner",
                  minutes: 47,
                  a: 0.8898229384794831,
                  b: 0.28824996086768806,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2,
                  a: 0.9257219664286822,
                  b: 0.5208904545288533,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 97,
                  a: 0.7284094404894859,
                  b: 0.9925082440022379,
                },
              ],
              seed: 100079,
            },
            "100082": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 5,
                  a: 0.5306002143770456,
                  b: 0.47496960405260324,
                },
              ],
              seed: 100082,
            },
            "100085": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1455,
                  a: 0.2828449544031173,
                  b: 0.30550178117118776,
                },
              ],
              seed: 100085,
            },
            "100088": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.07621177681721747,
                  b: 0.2724486307706684,
                },
              ],
              seed: 100088,
            },
            "100091": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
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
              seed: 100091,
            },
            "100094": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 3130,
                  a: 0.1966550590004772,
                  b: 0.46368669206276536,
                },
              ],
              seed: 100094,
            },
            "100097": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.14212260325439274,
                  b: 0.48008795571513474,
                },
              ],
              seed: 100097,
            },
            "100100": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 5,
                  a: 0.9536984867881984,
                  b: 0.5788431114051491,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 3360,
                  a: 0.08417369634844363,
                  b: 0.5318225275259465,
                },
              ],
              seed: 100100,
            },
            "100103": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 0,
                  a: 0.14286925876513124,
                  b: 0.522714362712577,
                },
              ],
              seed: 100103,
            },
            "100106": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 57,
                  a: 0.35100856702774763,
                  b: 0.8703391796443611,
                },
              ],
              seed: 100106,
            },
            "100109": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 2,
                  a: 0.7532586762681603,
                  b: 0.3340428969822824,
                },
              ],
              seed: 100109,
            },
            "100112": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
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
              seed: 100112,
            },
            "100115": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 45,
                  a: 0.23450301308184862,
                  b: 0.24855869519524276,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 17,
                  a: 0.5071725239977241,
                  b: 0.25482857041060925,
                },
              ],
              seed: 100115,
            },
            "100118": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 1685,
                  a: 0.9549372356850654,
                  b: 0.6999543593265116,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 1440,
                  a: 0.264544750796631,
                  b: 0.7641673141624779,
                },
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 2,
                  a: 0.22412188677117229,
                  b: 0.13262870395556092,
                },
              ],
              seed: 100118,
            },
            "100121": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 90,
                  a: 0.6282220694702119,
                  b: 0.48042865260504186,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 215,
                  a: 0.5422353779431432,
                  b: 0.9259552601724863,
                },
              ],
              seed: 100121,
            },
            "100124": {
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
                  op: "skip named",
                  who: "manager",
                  minutes: 45,
                  a: 0.6922479099594057,
                  b: 0.8128904341720045,
                },
                {
                  op: "delete",
                  who: "owner",
                  minutes: 15,
                  a: 0.6747594219632447,
                  b: 0.7198261555749923,
                },
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 45,
                  a: 0.5623492507729679,
                  b: 0.78732306859456,
                },
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 15,
                  a: 0.9214500153902918,
                  b: 0.5160595094785094,
                },
              ],
              seed: 100124,
            },
            "100127": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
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
              seed: 100127,
            },
            "100130": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 220,
                  a: 0.3020435424987227,
                  b: 0.3406988652423024,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 495,
                  a: 0.5192207193467766,
                  b: 0.9607120747677982,
                },
              ],
              seed: 100130,
            },
            "100133": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1485,
                  a: 0.0645364464726299,
                  b: 0.4726651671808213,
                },
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 0,
                  a: 0.8109076591208577,
                  b: 0.3522658012807369,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 0,
                  a: 0.531846429919824,
                  b: 0.217569372151047,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 2,
                  a: 0.3542766352184117,
                  b: 0.28882306814193726,
                },
              ],
              seed: 100133,
            },
            "100136": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 225,
                  a: 0.4816347286105156,
                  b: 0.22049390338361263,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 480,
                  a: 0.8564025666564703,
                  b: 0.8189621593337506,
                },
              ],
              seed: 100136,
            },
            "100139": {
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
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 2,
                  a: 0.9593415106646717,
                  b: 0.20882861642166972,
                },
                {
                  op: "take named",
                  who: "manager",
                  minutes: 2,
                  a: 0.6167403578292578,
                  b: 0.7468612047377974,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 4,
                  a: 0.12279579089954495,
                  b: 0.17932398174889386,
                },
                {
                  op: "take back dated",
                  who: "reader",
                  minutes: 770,
                  a: 0.7089467793703079,
                  b: 0.5581802227534354,
                },
              ],
              seed: 100139,
            },
            "100142": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1685,
                  a: 0.8925079319160432,
                  b: 0.6199952594470233,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 615,
                  a: 0.27140838210470974,
                  b: 0.6193282529711723,
                },
              ],
              seed: 100142,
            },
            "100145": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.5480434787459671,
                  b: 0.847370499977842,
                },
              ],
              seed: 100145,
            },
            "100148": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 680,
                  a: 0.4737836215645075,
                  b: 0.892896022181958,
                },
                {
                  op: "card button",
                  who: "manager",
                  minutes: 15,
                  a: 0.06316957878880203,
                  b: 0.9366495097056031,
                },
              ],
              seed: 100148,
            },
            "100151": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2170,
                  a: 0.9932859425898641,
                  b: 0.22701407223939896,
                },
              ],
              seed: 100151,
            },
            "100154": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 3170,
                  a: 0.005460883025079966,
                  b: 0.09459514869377017,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 5,
                  a: 0.09693123586475849,
                  b: 0.9861991042271256,
                },
              ],
              seed: 100154,
            },
            "100157": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 5,
                  a: 0.2234121069777757,
                  b: 0.041283236583694816,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 135,
                  a: 0.6728510104585439,
                  b: 0.062126571545377374,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 1440,
                  a: 0.7735355652403086,
                  b: 0.49388277996331453,
                },
              ],
              seed: 100157,
            },
            "100160": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1530,
                  a: 0.36952295107766986,
                  b: 0.5822266989853233,
                },
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 480,
                  a: 0.4627639518585056,
                  b: 0.5226636417210102,
                },
              ],
              seed: 100160,
            },
            "100178": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 527,
                  a: 0.8571182335726917,
                  b: 0.32478761370293796,
                },
              ],
              seed: 100178,
            },
            "100181": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 485,
                  a: 0.881008695345372,
                  b: 0.8012815993279219,
                },
              ],
              seed: 100181,
            },
            "100184": {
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
                  op: "batch",
                  who: "owner",
                  minutes: 527,
                  a: 0.22272770409472287,
                  b: 0.21664886246435344,
                },
              ],
              seed: 100184,
            },
            "100187": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1442,
                  a: 0.404570649843663,
                  b: 0.43444272596389055,
                },
              ],
              seed: 100187,
            },
            "100190": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 60,
                  a: 0.5866436620708555,
                  b: 0.5261617782525718,
                },
              ],
              seed: 100190,
            },
            "100193": {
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
                  op: "card button",
                  who: "owner",
                  minutes: 690,
                  a: 0.16922562033869326,
                  b: 0.444864216260612,
                },
              ],
              seed: 100193,
            },
            "100196": {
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
                  op: "telegram",
                  who: "manager",
                  minutes: 45,
                  a: 0.7550637638196349,
                  b: 0.9851206699386239,
                },
              ],
              seed: 100196,
            },
            "100199": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 570,
                  a: 0.5824025515466928,
                  b: 0.4104965296573937,
                },
              ],
              seed: 100199,
            },
            "100202": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 482,
                  a: 0.3763590131420642,
                  b: 0.03377882344648242,
                },
              ],
              seed: 100202,
            },
            "100205": {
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
                  op: "reassign",
                  who: "owner",
                  minutes: 182,
                  a: 0.9813375666271895,
                  b: 0.2634083949960768,
                },
              ],
              seed: 100205,
            },
            "100208": {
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
                  op: "import a list",
                  who: "owner",
                  minutes: 480,
                  a: 0.2856366285122931,
                  b: 0.4072171568404883,
                },
              ],
              seed: 100208,
            },
            "100211": {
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
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 527,
                  a: 0.1106205452233553,
                  b: 0.1303430451080203,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 135,
                  a: 0.0388891885522753,
                  b: 0.1978697287850082,
                },
              ],
              seed: 100211,
            },
            "100214": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 215,
                  a: 0.25928535405546427,
                  b: 0.02798136742785573,
                },
              ],
              seed: 100214,
            },
            "100217": {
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
                  op: "card button",
                  who: "owner",
                  minutes: 1500,
                  a: 0.897007112391293,
                  b: 0.07009937707334757,
                },
              ],
              seed: 100217,
            },
            "100220": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 45,
                  a: 0.6722815281245857,
                  b: 0.9156644572503865,
                },
              ],
              seed: 100220,
            },
            "100223": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 570,
                  a: 0.13553340057842433,
                  b: 0.4778847936540842,
                },
              ],
              seed: 100223,
            },
            "100226": {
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
                  op: "card button",
                  who: "owner",
                  minutes: 407,
                  a: 0.6122454854194075,
                  b: 0.9526690884958953,
                },
              ],
              seed: 100226,
            },
            "100229": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1535,
                  a: 0.7894256934523582,
                  b: 0.2685739465523511,
                },
              ],
              seed: 100229,
            },
            "100232": {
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
                  op: "web form",
                  who: "owner",
                  minutes: 1445,
                  a: 0.45510359457693994,
                  b: 0.48787098261527717,
                },
              ],
              seed: 100232,
            },
            "100235": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 215,
                  a: 0.6924990999978036,
                  b: 0.06840761541388929,
                },
              ],
              seed: 100235,
            },
            "100238": {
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
                  op: "take back dated",
                  who: "owner",
                  minutes: 1515,
                  a: 0.034133021254092455,
                  b: 0.2705336802173406,
                },
              ],
              seed: 100238,
            },
            "100241": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 0,
                  a: 0.43057968909852207,
                  b: 0.030106889316812158,
                },
              ],
              seed: 100241,
            },
            "100244": {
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
                  minutes: 3370,
                  a: 0.6535564989317209,
                  b: 0.29591648327186704,
                },
              ],
              seed: 100244,
            },
            "100247": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 90,
                  a: 0.05187809490598738,
                  b: 0.8200823520310223,
                },
              ],
              seed: 100247,
            },
            "100250": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 45,
                  a: 0.1786094845738262,
                  b: 0.8367146265227348,
                },
              ],
              seed: 100250,
            },
            "100253": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 1655,
                  a: 0.3129005851224065,
                  b: 0.09993523033335805,
                },
              ],
              seed: 100253,
            },
            "100256": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-12-31",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 1455,
                  a: 0.5203077378682792,
                  b: 0.9460861391853541,
                },
              ],
              seed: 100256,
            },
            "100259": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 15,
                  a: 0.8163565115537494,
                  b: 0.6826740505639464,
                },
              ],
              seed: 100259,
            },
            "100262": {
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
                  op: "reassign",
                  who: "owner",
                  minutes: 590,
                  a: 0.32863826979883015,
                  b: 0.4082079450599849,
                },
              ],
              seed: 100262,
            },
            "100265": {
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
                  op: "web form from the card",
                  who: "owner",
                  minutes: 200,
                  a: 0.40124217001721263,
                  b: 0.45187989552505314,
                },
              ],
              seed: 100265,
            },
            "100268": {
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
                  op: "card skip button",
                  who: "owner",
                  minutes: 207,
                  a: 0.434485120465979,
                  b: 0.43749878578819335,
                },
              ],
              seed: 100268,
            },
            "100271": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "card skip button",
                  who: "owner",
                  minutes: 245,
                  a: 0.939111574087292,
                  b: 0.7188906047958881,
                },
              ],
              seed: 100271,
            },
            "100274": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 135,
                  a: 0.14149308926425874,
                  b: 0.1868906025774777,
                },
              ],
              seed: 100274,
            },
            "100277": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "telegram skip",
                  who: "adder",
                  minutes: 1860,
                  a: 0.9181365703698248,
                  b: 0.1702267942018807,
                },
              ],
              seed: 100277,
            },
            "100280": {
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
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 15,
                  a: 0.90374486008659,
                  b: 0.23668454494327307,
                },
              ],
              seed: 100280,
            },
            "100283": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: true,
              startHour: 8,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 3097,
                  a: 0.1758334538899362,
                  b: 0.30970708513632417,
                },
              ],
              seed: 100283,
            },
            "100286": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 0,
                  a: 0.902398212114349,
                  b: 0.2018374956678599,
                },
              ],
              seed: 100286,
            },
            "100289": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 595,
                  a: 0.3685736753977835,
                  b: 0.6823240604717284,
                },
              ],
              seed: 100289,
            },
            "100292": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 200,
                  a: 0.12108897510915995,
                  b: 0.5445570212323219,
                },
              ],
              seed: 100292,
            },
            "100295": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 2505,
                  a: 0.5655317939817905,
                  b: 0.603376277256757,
                },
              ],
              seed: 100295,
            },
            "100298": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 0,
                  a: 0.7921672123484313,
                  b: 0.11370439385063946,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 45,
                  a: 0.7424169536679983,
                  b: 0.7215713723562658,
                },
              ],
              seed: 100298,
            },
            "100301": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 492,
                  a: 0.6921006792690605,
                  b: 0.1819328758865595,
                },
              ],
              seed: 100301,
            },
            "100304": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 30,
                  a: 0.02912312699481845,
                  b: 0.03725862014107406,
                },
                {
                  op: "extra",
                  who: "manager",
                  minutes: 0,
                  a: 0.025519094662740827,
                  b: 0.46719522308558226,
                },
              ],
              seed: 100304,
            },
            "100307": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 225,
                  a: 0.6221942470874637,
                  b: 0.034035919001325965,
                },
              ],
              seed: 100307,
            },
            "100310": {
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
                  op: "tap on the row",
                  who: "owner",
                  minutes: 90,
                  a: 0.6049172764178365,
                  b: 0.8356195013038814,
                },
              ],
              seed: 100310,
            },
            "100313": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 525,
                  a: 0.6361825549975038,
                  b: 0.07153806276619434,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.7633142827544361,
                  b: 0.9922006512060761,
                },
              ],
              seed: 100313,
            },
            "100316": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 2,
                  a: 0.4383518281392753,
                  b: 0.7561737450305372,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1440,
                  a: 0.404570649843663,
                  b: 0.43444272596389055,
                },
              ],
              seed: 100316,
            },
            "100319": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 0,
                  a: 0.8978322136681527,
                  b: 0.030016442760825157,
                },
              ],
              seed: 100319,
            },
            "100322": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 685,
                  a: 0.6396549153141677,
                  b: 0.39420384261757135,
                },
              ],
              seed: 100322,
            },
            "100325": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 7,
                  a: 0.45666004065424204,
                  b: 0.6760100249666721,
                },
              ],
              seed: 100325,
            },
            "100328": {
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
                  op: "reassign",
                  who: "owner",
                  minutes: 587,
                  a: 0.8589868650306016,
                  b: 0.2090711211785674,
                },
              ],
              seed: 100328,
            },
            "100331": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 617,
                  a: 0.4020015853457153,
                  b: 0.7657983703538775,
                },
              ],
              seed: 100331,
            },
            "100334": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 1920,
                  a: 0.9240437296684831,
                  b: 0.24053144711069763,
                },
              ],
              seed: 100334,
            },
            "100337": {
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
                  who: "owner",
                  minutes: 1784,
                  a: 0.5469745192676783,
                  b: 0.7920964846853167,
                },
              ],
              seed: 100337,
            },
            "100340": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "manager",
                  minutes: 1925,
                  a: 0.5575714583974332,
                  b: 0.9772112800274044,
                },
              ],
              seed: 100340,
            },
            "100343": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 525,
                  a: 0.23395341052673757,
                  b: 0.715396499959752,
                },
              ],
              seed: 100343,
            },
            "100346": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 0,
                  a: 0.9836032120510936,
                  b: 0.504468594212085,
                },
              ],
              seed: 100346,
            },
            "100349": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 407,
                  a: 0.6122454854194075,
                  b: 0.9526690884958953,
                },
              ],
              seed: 100349,
            },
            "100352": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1535,
                  a: 0.7329978407360613,
                  b: 0.5179728327784687,
                },
              ],
              seed: 100352,
            },
            "100355": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 150,
                  a: 0.5139188575558364,
                  b: 0.29224008973687887,
                },
              ],
              seed: 100355,
            },
            "100358": {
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
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 225,
                  a: 0.8231129748746753,
                  b: 0.33571096253581345,
                },
              ],
              seed: 100358,
            },
            "100361": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 110,
                  a: 0.4844646274577826,
                  b: 0.22473651403561234,
                },
              ],
              seed: 100361,
            },
            "100364": {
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
                  op: "add plan",
                  who: "owner",
                  minutes: 0,
                  a: 0.04308003140613437,
                  b: 0.6612473470158875,
                },
                {
                  op: "take named",
                  who: "manager",
                  minutes: 490,
                  a: 0.3611568296328187,
                  b: 0.3230693330988288,
                },
              ],
              seed: 100364,
            },
            "100367": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 90,
                  a: 0.8420457746833563,
                  b: 0.07445128564722836,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 480,
                  a: 0.8191409034188837,
                  b: 0.3685457173269242,
                },
              ],
              seed: 100367,
            },
            "100370": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 120,
                  a: 0.26647373335435987,
                  b: 0.29948553047142923,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 1440,
                  a: 0.5929280694108456,
                  b: 0.6402336829341948,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 1440,
                  a: 0.39828658825717866,
                  b: 0.40918418881483376,
                },
              ],
              seed: 100370,
            },
            "100373": {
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
                  minutes: 15,
                  a: 0.6355548594146967,
                  b: 0.4035138792824,
                },
              ],
              seed: 100373,
            },
            "100376": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 447,
                  a: 0.3967037631664425,
                  b: 0.60442512226291,
                },
              ],
              seed: 100376,
            },
            "100379": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1920,
                  a: 0.3333080234006047,
                  b: 0.22025526082143188,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 200,
                  a: 0.7612859967630357,
                  b: 0.3926316916476935,
                },
              ],
              seed: 100379,
            },
            "100382": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 92,
                  a: 0.9657461747992784,
                  b: 0.8922035512514412,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 45,
                  a: 0.979915834730491,
                  b: 0.8423497478943318,
                },
              ],
              seed: 100382,
            },
            "100385": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 480,
                  a: 0.3490235412027687,
                  b: 0.17325637070462108,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 90,
                  a: 0.11417194246314466,
                  b: 0.5498363894876093,
                },
              ],
              seed: 100385,
            },
            "100388": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.42546972120180726,
                  b: 0.8383419162128121,
                },
              ],
              seed: 100388,
            },
            "100391": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 1440,
                  a: 0.8037776444107294,
                  b: 0.5080410968512297,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 200,
                  a: 0.5811477666720748,
                  b: 0.6611937670968473,
                },
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 180,
                  a: 0.9638816819060594,
                  b: 0.9844022167380899,
                },
              ],
              seed: 100391,
            },
            "100394": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1550,
                  a: 0.6337175860535353,
                  b: 0.7970550439786166,
                },
              ],
              seed: 100394,
            },
            "100397": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 485,
                  a: 0.3668875969015062,
                  b: 0.041939968010410666,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 5,
                  a: 0.7872985333669931,
                  b: 0.8847812085878104,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 90,
                  a: 0.945242683403194,
                  b: 0.06925880792550743,
                },
              ],
              seed: 100397,
            },
            "100400": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 7,
                  a: 0.936022630892694,
                  b: 0.30739885894581676,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.8336447551846504,
                  b: 0.7151509351097047,
                },
              ],
              seed: 100400,
            },
            "100403": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 2,
                  a: 0.4252019866835326,
                  b: 0.5660335735883564,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 2,
                  a: 0.15400217520073056,
                  b: 0.8750366885215044,
                },
                {
                  op: "delete",
                  who: "owner",
                  minutes: 1440,
                  a: 0.57826908538118,
                  b: 0.9938948850613087,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 135,
                  a: 0.4044242207892239,
                  b: 0.998504105489701,
                },
              ],
              seed: 100403,
            },
            "100406": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1440,
                  a: 0.18453143374063075,
                  b: 0.6563787823542953,
                },
              ],
              seed: 100406,
            },
            "100409": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 2972,
                  a: 0.4057251682970673,
                  b: 0.2660943220835179,
                },
              ],
              seed: 100409,
            },
            "100412": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 2972,
                  a: 0.6718615025747567,
                  b: 0.2563121863640845,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 480,
                  a: 0.695056764408946,
                  b: 0.618207773193717,
                },
              ],
              seed: 100412,
            },
            "100415": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 15,
                  a: 0.1120712817646563,
                  b: 0.2980624071788043,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 0,
                  a: 0.7586511510889977,
                  b: 0.5107812962960452,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 2,
                  a: 0.923334491904825,
                  b: 0.04571755090728402,
                },
              ],
              seed: 100415,
            },
            "100418": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 30,
                  a: 0.3790519598405808,
                  b: 0.26468456303700805,
                },
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 480,
                  a: 0.2180860792286694,
                  b: 0.7185105672106147,
                },
              ],
              seed: 100418,
            },
            "100421": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip and undo",
                  who: "manager",
                  minutes: 3065,
                  a: 0.9291740958578885,
                  b: 0.9660521384794265,
                },
              ],
              seed: 100421,
            },
            "100424": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 2972,
                  a: 0.4057251682970673,
                  b: 0.2660943220835179,
                },
              ],
              seed: 100424,
            },
            "100427": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 1640,
                  a: 0.48207638319581747,
                  b: 0.32526407786644995,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 15,
                  a: 0.3129005851224065,
                  b: 0.09993523033335805,
                },
              ],
              seed: 100427,
            },
            "100430": {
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
                  op: "take and undo",
                  who: "owner",
                  minutes: 1922,
                  a: 0.284107111627236,
                  b: 0.7561980844475329,
                },
              ],
              seed: 100430,
            },
            "100433": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 4,
                  a: 0.8338314823340625,
                  b: 0.1840258294250816,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 45,
                  a: 0.17128422716632485,
                  b: 0.3441035265568644,
                },
              ],
              seed: 100433,
            },
            "100436": {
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
                  op: "add plan",
                  who: "owner",
                  minutes: 0,
                  a: 0.04308003140613437,
                  b: 0.6612473470158875,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 5,
                  a: 0.19321539578959346,
                  b: 0.5473496734630316,
                },
              ],
              seed: 100436,
            },
            "100439": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip",
                  who: "owner",
                  minutes: 12,
                  a: 0.7227870733477175,
                  b: 0.7544465705286711,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 200,
                  a: 0.3720343082677573,
                  b: 0.5125348609872162,
                },
              ],
              seed: 100439,
            },
            "100442": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 0,
                  a: 0.1102820246014744,
                  b: 0.18794837244786322,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 0,
                  a: 0.5782385158818215,
                  b: 0.23067489988170564,
                },
              ],
              seed: 100442,
            },
            "100445": {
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
                  op: "change time",
                  who: "owner",
                  minutes: 15,
                  a: 0.5965325012803078,
                  b: 0.18621977814473212,
                },
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 2130,
                  a: 0.2790531616192311,
                  b: 0.7079749556723982,
                },
              ],
              seed: 100445,
            },
            "100448": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 4527,
                  a: 0.862413078546524,
                  b: 0.8026073079090565,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 200,
                  a: 0.593490252038464,
                  b: 0.3669118997640908,
                },
              ],
              seed: 100448,
            },
            "100451": {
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
                  op: "web form",
                  who: "owner",
                  minutes: 50,
                  a: 0.7769179765600711,
                  b: 0.9829380391165614,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.8634246399160475,
                  b: 0.773976523661986,
                },
              ],
              seed: 100451,
            },
            "100454": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 502,
                  a: 0.4740331876091659,
                  b: 0.8789620662573725,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 90,
                  a: 0.4407935671042651,
                  b: 0.9480646713636816,
                },
              ],
              seed: 100454,
            },
            "100457": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take named",
                  who: "adder",
                  minutes: 680,
                  a: 0.832076801918447,
                  b: 0.8520826543681324,
                },
                {
                  op: "web form for earlier",
                  who: "adder",
                  minutes: 45,
                  a: 0.07191657717339694,
                  b: 0.013603223487734795,
                },
              ],
              seed: 100457,
            },
            "100460": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 200,
                  a: 0.4722643487621099,
                  b: 0.9289031999651343,
                },
                {
                  op: "web form",
                  who: "adder",
                  minutes: 15,
                  a: 0.914916395675391,
                  b: 0.5217252359725535,
                },
              ],
              seed: 100460,
            },
            "100463": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 485,
                  a: 0.8219917486421764,
                  b: 0.4158532600849867,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 45,
                  a: 0.7424169536679983,
                  b: 0.7215713723562658,
                },
              ],
              seed: 100463,
            },
            "100466": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.2826165084261447,
                  b: 0.2909744814969599,
                },
              ],
              seed: 100466,
            },
            "100469": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1490,
                  a: 0.664543379098177,
                  b: 0.08911816077306867,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 1665,
                  a: 0.7367390641011298,
                  b: 0.7955936717335135,
                },
              ],
              seed: 100469,
            },
            "100472": {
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
                  op: "batch",
                  who: "owner",
                  minutes: 19,
                  a: 0.8126825287472457,
                  b: 0.46475072647444904,
                },
              ],
              seed: 100472,
            },
            "100475": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 200,
                  a: 0.3743073893710971,
                  b: 0.5988261017482728,
                },
              ],
              seed: 100475,
            },
            "100478": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 90,
                  a: 0.5254513956606388,
                  b: 0.7802950385957956,
                },
              ],
              seed: 100478,
            },
            "100481": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 680,
                  a: 0.403254983946681,
                  b: 0.16142823407426476,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 0,
                  a: 0.2704048175364733,
                  b: 0.789896254427731,
                },
              ],
              seed: 100481,
            },
            "100484": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 204,
                  a: 0.6402089891489595,
                  b: 0.7227105521596968,
                },
              ],
              seed: 100484,
            },
            "100487": {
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
                  op: "take",
                  who: "manager",
                  minutes: 662,
                  a: 0.22685612668283284,
                  b: 0.9033609756734222,
                },
              ],
              seed: 100487,
            },
            "100490": {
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
                  op: "health copy",
                  who: "owner",
                  minutes: 485,
                  a: 0.8053332946728915,
                  b: 0.045660204254090786,
                },
              ],
              seed: 100490,
            },
            "100493": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-10-22",
              steps: [],
              seed: 100493,
            },
            "100496": {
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
                  op: "health copy",
                  who: "owner",
                  minutes: 660,
                  a: 0.9576102113351226,
                  b: 0.16706560435704887,
                },
              ],
              seed: 100496,
            },
            "100499": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 65,
                  a: 0.6644701012410223,
                  b: 0.3990254478994757,
                },
              ],
              seed: 100499,
            },
            "100502": {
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
                  op: "take early",
                  who: "owner",
                  minutes: 5,
                  a: 0.953083831584081,
                  b: 0.06549911317415535,
                },
              ],
              seed: 100502,
            },
            "100505": {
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
                  op: "take early",
                  who: "owner",
                  minutes: 97,
                  a: 0.7706584965344518,
                  b: 0.8135973091702908,
                },
              ],
              seed: 100505,
            },
            "100508": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [],
              seed: 100508,
            },
            "100511": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 3377,
                  a: 0.6465019197203219,
                  b: 0.656478471821174,
                },
              ],
              seed: 100511,
            },
            "100514": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take and undo",
                  who: "manager",
                  minutes: 1442,
                  a: 0.5295440307818353,
                  b: 0.7249296063091606,
                },
              ],
              seed: 100514,
            },
            "100517": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 15,
                  a: 0.24664507992565632,
                  b: 0.8464806391857564,
                },
              ],
              seed: 100517,
            },
            "100520": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-03-29",
              steps: [],
              seed: 100520,
            },
            "100523": {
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
                  op: "change time",
                  who: "owner",
                  minutes: 0,
                  a: 0.39912090613506734,
                  b: 0.10965843754820526,
                },
                {
                  op: "take and undo",
                  who: "adder",
                  minutes: 200,
                  a: 0.3923145264852792,
                  b: 0.8465464343316853,
                },
              ],
              seed: 100523,
            },
            "100526": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-12-30",
              steps: [],
              seed: 100526,
            },
            "100529": {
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
                  op: "skip named",
                  who: "owner",
                  minutes: 7,
                  a: 0.5332087704446167,
                  b: 0.9122484093531966,
                },
              ],
              seed: 100529,
            },
            "100532": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [],
              seed: 100532,
            },
            "100535": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 5,
                  a: 0.9320029788650572,
                  b: 0.21338733029551804,
                },
              ],
              seed: 100535,
            },
            "100538": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1920,
                  a: 0.7536858543753624,
                  b: 0.8379388595931232,
                },
              ],
              seed: 100538,
            },
            "100541": {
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
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.5845592790283263,
                  b: 0.13115434627979994,
                },
              ],
              seed: 100541,
            },
            "100544": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-10-24",
              steps: [],
              seed: 100544,
            },
            "100547": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-22",
              steps: [],
              seed: 100547,
            },
            "100550": {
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
                  op: "delete",
                  who: "owner",
                  minutes: 5,
                  a: 0.7444096577819437,
                  b: 0.8706453475169837,
                },
              ],
              seed: 100550,
            },
            "100553": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "take",
                  who: "manager",
                  minutes: 3017,
                  a: 0.58150181802921,
                  b: 0.5650686426088214,
                },
              ],
              seed: 100553,
            },
            "100556": {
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
                  op: "edit time a little",
                  who: "owner",
                  minutes: 962,
                  a: 0.7560266458895057,
                  b: 0.46599430381320417,
                },
              ],
              seed: 100556,
            },
            "100559": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1972,
                  a: 0.3249046574346721,
                  b: 0.40121382870711386,
                },
              ],
              seed: 100559,
            },
            "100562": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1485,
                  a: 0.023002130212262273,
                  b: 0.037744872039183974,
                },
                {
                  op: "snooze",
                  who: "owner",
                  minutes: 1440,
                  a: 0.42373359971679747,
                  b: 0.882894225185737,
                },
              ],
              seed: 100562,
            },
            "100565": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "managed",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "batch named",
                  who: "manager",
                  minutes: 415,
                  a: 0.2087447694502771,
                  b: 0.635267231380567,
                },
              ],
              seed: 100565,
            },
            "100568": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 4087,
                  a: 0.4777333131060004,
                  b: 0.3104669351596385,
                },
              ],
              seed: 100568,
            },
            "100571": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "skip",
                  who: "owner",
                  minutes: 15,
                  a: 0.059044993948191404,
                  b: 0.08031529770232737,
                },
                {
                  op: "skip and undo",
                  who: "manager",
                  minutes: 1485,
                  a: 0.5590322930365801,
                  b: 0.051201469730585814,
                },
              ],
              seed: 100571,
            },
            "100574": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 47,
                  a: 0.29679639055393636,
                  b: 0.04333640821278095,
                },
              ],
              seed: 100574,
            },
            "100577": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 2127,
                  a: 0.9028406797442585,
                  b: 0.3339038249105215,
                },
              ],
              seed: 100577,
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
