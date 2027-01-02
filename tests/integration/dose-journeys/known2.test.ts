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
const OUT = "journeys-out/known-all-2.jsonl";
const ONLY = process.env.CHAINS_SET;
/** A list of seeds, instead of a range. */
const SEEDS =
  "100002,100005,100008,100011,100014,100017,100020,100023,100026,100029,100032,100035,100038,100041,100044,100047,100050,100053,100056,100059,100062,100065,100068,100071,100074,100077,100080,100083,100086,100089,100092,100095,100098,100101,100104,100107,100110,100113,100116,100119,100122,100125,100128,100131,100134,100137,100140,100143,100146,100149,100152,100155,100158,100176,100179,100182,100185,100188,100191,100194,100197,100200,100203,100206,100209,100212,100215,100218,100221,100224,100227,100230,100233,100236,100239,100242,100245,100248,100251,100254,100257,100260,100263,100266,100269,100272,100275,100278,100281,100284,100287,100290,100293,100296,100299,100302,100305,100308,100311,100314,100317,100320,100323,100326,100329,100332,100335,100338,100341,100344,100347,100350,100353,100356,100359,100362,100365,100368,100371,100374,100377,100380,100383,100386,100389,100392,100395,100398,100401,100404,100407,100410,100413,100416,100419,100422,100425,100428,100431,100434,100437,100440,100443,100446,100449,100452,100455,100458,100461,100464,100467,100470,100473,100476,100479,100482,100485,100488,100491,100494,100497,100500,100503,100506,100509,100512,100515,100518,100521,100524,100527,100530,100533,100536,100539,100542,100545,100548,100551,100554,100557,100560,100563,100566,100569,100572,100575"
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
            "100002": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 335,
                  a: 0.5702628109138459,
                  b: 0.7531197816133499,
                },
                {
                  op: "pause",
                  who: "owner",
                  minutes: 200,
                  a: 0.5953185914549977,
                  b: 0.49725723336450756,
                },
              ],
              seed: 100002,
            },
            "100005": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-24",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 2,
                  a: 0.672578786034137,
                  b: 0.5793671598657966,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 5,
                  a: 0.5160786414053291,
                  b: 0.35814177710562944,
                },
              ],
              seed: 100005,
            },
            "100008": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 0,
                  a: 0.7914896490983665,
                  b: 0.22018940304405987,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.5680924674961716,
                  b: 0.39404018921777606,
                },
              ],
              seed: 100008,
            },
            "100011": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 5,
                  a: 0.13003402878530324,
                  b: 0.5883576921187341,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.025181495118886232,
                  b: 0.6752272427547723,
                },
              ],
              seed: 100011,
            },
            "100014": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 5,
                  a: 0.5591308292932808,
                  b: 0.780605735257268,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 5,
                  a: 0.14844389725476503,
                  b: 0.2742482873145491,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 15,
                  a: 0.7457590370904654,
                  b: 0.37655342393554747,
                },
              ],
              seed: 100014,
            },
            "100017": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 482,
                  a: 0.7855791093315929,
                  b: 0.27035856526345015,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.9533407497219741,
                  b: 0.24616300757043064,
                },
              ],
              seed: 100017,
            },
            "100020": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 100,
                  a: 0.08156215073540807,
                  b: 0.655165217583999,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 15,
                  a: 0.8731261908542365,
                  b: 0.2646277607418597,
                },
              ],
              seed: 100020,
            },
            "100023": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1920,
                  a: 0.588921919465065,
                  b: 0.39635353651829064,
                },
              ],
              seed: 100023,
            },
            "100026": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 270,
                  a: 0.6557720915880054,
                  b: 0.961470959475264,
                },
              ],
              seed: 100026,
            },
            "100029": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 20,
                  a: 0.4583524144254625,
                  b: 0.3475470417179167,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 0,
                  a: 0.39836248103529215,
                  b: 0.92830366990529,
                },
                {
                  op: "reassign",
                  who: "manager",
                  minutes: 5,
                  a: 0.8048966825008392,
                  b: 0.43378747208043933,
                },
              ],
              seed: 100029,
            },
            "100032": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1595,
                  a: 0.4563670502975583,
                  b: 0.5120570415165275,
                },
              ],
              seed: 100032,
            },
            "100035": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1920,
                  a: 0.3753578085452318,
                  b: 0.25269617582671344,
                },
              ],
              seed: 100035,
            },
            "100038": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 680,
                  a: 0.023008479736745358,
                  b: 0.3015062320046127,
                },
              ],
              seed: 100038,
            },
            "100041": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "card button",
                  who: "adder",
                  minutes: 1455,
                  a: 0.29701451398432255,
                  b: 0.48092723777517676,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.11140032159164548,
                  b: 0.9628205420449376,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 32,
                  a: 0.08521477156318724,
                  b: 0.19172370503656566,
                },
              ],
              seed: 100041,
            },
            "100044": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 2,
                  a: 0.1806189902126789,
                  b: 0.40501034702174366,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 0,
                  a: 0.8583261796738952,
                  b: 0.7908125186804682,
                },
                {
                  op: "pause",
                  who: "owner",
                  minutes: 52,
                  a: 0.7991016460582614,
                  b: 0.8146758773364127,
                },
              ],
              seed: 100044,
            },
            "100047": {
              set: "one fixed",
              plans: [{ times: ["08:00", "20:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2929,
                  a: 0.23470445768907666,
                  b: 0.3195125977508724,
                },
              ],
              seed: 100047,
            },
            "100050": {
              set: "one fixed",
              plans: [{ times: ["21:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 15,
                  a: 0.28052538726478815,
                  b: 0.6316711520776153,
                },
                {
                  op: "wait",
                  who: "adder",
                  minutes: 90,
                  a: 0.506434329552576,
                  b: 0.7201437025796622,
                },
              ],
              seed: 100050,
            },
            "100053": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 95,
                  a: 0.49904776364564896,
                  b: 0.8298715357668698,
                },
              ],
              seed: 100053,
            },
            "100056": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 290,
                  a: 0.9004172726999968,
                  b: 0.9886057307012379,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 1530,
                  a: 0.7820527027361095,
                  b: 0.19423866760917008,
                },
              ],
              seed: 100056,
            },
            "100059": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 585,
                  a: 0.6382168913260102,
                  b: 0.18916905648075044,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 1535,
                  a: 0.34625141811557114,
                  b: 0.54032619507052,
                },
              ],
              seed: 100059,
            },
            "100062": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["20:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 1920,
                  a: 0.617437367560342,
                  b: 0.8135325079783797,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 2,
                  a: 0.4000312495045364,
                  b: 0.4357500486075878,
                },
                {
                  op: "take early",
                  who: "adder",
                  minutes: 90,
                  a: 0.8340693300124258,
                  b: 0.5708628727588803,
                },
              ],
              seed: 100062,
            },
            "100065": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 480,
                  a: 0.9357858749572188,
                  b: 0.29795979568734765,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 15,
                  a: 0.6455600126646459,
                  b: 0.8096039730589837,
                },
              ],
              seed: 100065,
            },
            "100068": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1642,
                  a: 0.34007254592143,
                  b: 0.5750126168131828,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 5,
                  a: 0.5146469408646226,
                  b: 0.5743477318901569,
                },
              ],
              seed: 100068,
            },
            "100071": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 1440,
                  a: 0.2623919958714396,
                  b: 0.8496354715898633,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 290,
                  a: 0.498875085497275,
                  b: 0.36651109787635505,
                },
              ],
              seed: 100071,
            },
            "100074": {
              set: "two fixed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], byDay: "MO,TH" },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1545,
                  a: 0.7078376379795372,
                  b: 0.9198524372186512,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 0,
                  a: 0.38870019325986505,
                  b: 0.26837694901041687,
                },
              ],
              seed: 100074,
            },
            "100077": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 45,
                  a: 0.19624540279619396,
                  b: 0.37469649431295693,
                },
              ],
              seed: 100077,
            },
            "100080": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 2,
                  a: 0.8756679880898446,
                  b: 0.5250507968012244,
                },
              ],
              seed: 100080,
            },
            "100083": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 92,
                  a: 0.3169956444762647,
                  b: 0.12668589199893177,
                },
              ],
              seed: 100083,
            },
            "100086": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.6565660065971315,
                  b: 0.9177125708665699,
                },
              ],
              seed: 100086,
            },
            "100089": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 400,
                  a: 0.02049952675588429,
                  b: 0.6238482326734811,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 3000,
                  a: 0.8590596590656787,
                  b: 0.6013197430875152,
                },
              ],
              seed: 100089,
            },
            "100092": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 480,
                  a: 0.9416254025418311,
                  b: 0.4073915663175285,
                },
              ],
              seed: 100092,
            },
            "100095": {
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
                  minutes: 90,
                  a: 0.2964490610174835,
                  b: 0.8845153455622494,
                },
              ],
              seed: 100095,
            },
            "100098": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2505,
                  a: 0.9927463289350271,
                  b: 0.8403705998789519,
                },
              ],
              seed: 100098,
            },
            "100101": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 205,
                  a: 0.5619716448709369,
                  b: 0.6296612452715635,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 90,
                  a: 0.13399762171320617,
                  b: 0.44818992842920125,
                },
              ],
              seed: 100101,
            },
            "100104": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.3037974440958351,
                  b: 0.9269079566001892,
                },
              ],
              seed: 100104,
            },
            "100107": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 5,
                  a: 0.6160676199942827,
                  b: 0.5866719211917371,
                },
              ],
              seed: 100107,
            },
            "100110": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2,
                  a: 0.7864401992410421,
                  b: 0.9495773024391383,
                },
              ],
              seed: 100110,
            },
            "100113": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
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
              seed: 100113,
            },
            "100116": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 13,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2,
                  a: 0.7419903022237122,
                  b: 0.1861375612206757,
                },
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 0,
                  a: 0.37737673567608,
                  b: 0.02945522195659578,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 2895,
                  a: 0.7707316146697849,
                  b: 0.07370157819241285,
                },
              ],
              seed: 100116,
            },
            "100119": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 92,
                  a: 0.31504991580732167,
                  b: 0.8367362490389496,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 480,
                  a: 0.7160489542875439,
                  b: 0.42987178289331496,
                },
              ],
              seed: 100119,
            },
            "100122": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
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
                  minutes: 90,
                  a: 0.46032829442992806,
                  b: 0.5012581509072334,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 20,
                  a: 0.34783861646428704,
                  b: 0.7829077779315412,
                },
              ],
              seed: 100122,
            },
            "100125": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 2925,
                  a: 0.9905162598006427,
                  b: 0.8907764488831162,
                },
              ],
              seed: 100125,
            },
            "100128": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], asNeeded: true },
              ],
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
              seed: 100128,
            },
            "100131": {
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
              seed: 100131,
            },
            "100134": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 95,
                  a: 0.7470410757232457,
                  b: 0.8110502411145717,
                },
              ],
              seed: 100134,
            },
            "100137": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 0,
                  a: 0.7851063255220652,
                  b: 0.6621572785079479,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 90,
                  a: 0.9629657529294491,
                  b: 0.040312250377610326,
                },
              ],
              seed: 100137,
            },
            "100140": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 1440,
                  a: 0.6565660065971315,
                  b: 0.9177125708665699,
                },
              ],
              seed: 100140,
            },
            "100143": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change kind",
                  who: "owner",
                  minutes: 2886,
                  a: 0.6894810751546174,
                  b: 0.7875069088768214,
                },
                {
                  op: "card button",
                  who: "owner",
                  minutes: 1440,
                  a: 0.5499232735019177,
                  b: 0.9790864996612072,
                },
                {
                  op: "web form from the card",
                  who: "owner",
                  minutes: 2,
                  a: 0.9649109831079841,
                  b: 0.01758731179870665,
                },
              ],
              seed: 100143,
            },
            "100146": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change kind",
                  who: "manager",
                  minutes: 12,
                  a: 0.8655608620028943,
                  b: 0.3345278634224087,
                },
              ],
              seed: 100146,
            },
            "100149": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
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
              seed: 100149,
            },
            "100152": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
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
              seed: 100152,
            },
            "100155": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 90,
                  a: 0.1531320265494287,
                  b: 0.06337379617616534,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 0,
                  a: 0.20283167390152812,
                  b: 0.8032108442857862,
                },
              ],
              seed: 100155,
            },
            "100158": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 15,
                  a: 0.22135580726899207,
                  b: 0.42953627719543874,
                },
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 90,
                  a: 0.9634721241891384,
                  b: 0.5579854613170028,
                },
              ],
              seed: 100158,
            },
            "100176": {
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
                  op: "batch",
                  who: "owner",
                  minutes: 15,
                  a: 0.2512516435235739,
                  b: 0.08816428482532501,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 210,
                  a: 0.6221942470874637,
                  b: 0.034035919001325965,
                },
              ],
              seed: 100176,
            },
            "100179": {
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
                  op: "extra",
                  who: "owner",
                  minutes: 5,
                  a: 0.46069895871914923,
                  b: 0.7168898633681238,
                },
              ],
              seed: 100179,
            },
            "100182": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 2932,
                  a: 0.2988300514407456,
                  b: 0.3506283143069595,
                },
              ],
              seed: 100182,
            },
            "100185": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 0,
                  a: 0.8666115419473499,
                  b: 0.16661958256736398,
                },
              ],
              seed: 100185,
            },
            "100188": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 4,
                  a: 0.5308929705061018,
                  b: 0.006280637811869383,
                },
              ],
              seed: 100188,
            },
            "100191": {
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
                  op: "tap on the row",
                  who: "owner",
                  minutes: 480,
                  a: 0.6079932828433812,
                  b: 0.5462057054974139,
                },
              ],
              seed: 100191,
            },
            "100194": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 1595,
                  a: 0.7427870300598443,
                  b: 0.7277389182709157,
                },
              ],
              seed: 100194,
            },
            "100197": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 7,
                  a: 0.45666004065424204,
                  b: 0.6760100249666721,
                },
              ],
              seed: 100197,
            },
            "100200": {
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
                  op: "batch",
                  who: "owner",
                  minutes: 5,
                  a: 0.95123305125162,
                  b: 0.039803302148357034,
                },
                {
                  op: "take and undo",
                  who: "owner",
                  minutes: 200,
                  a: 0.09026199020445347,
                  b: 0.22968915360979736,
                },
              ],
              seed: 100200,
            },
            "100203": {
              set: "one fixed",
              plans: [{ times: ["08:00"], byDay: "MO,WE,FR" }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 480,
                  a: 0.09845761978067458,
                  b: 0.7351209500338882,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 0,
                  a: 0.21089795674197376,
                  b: 0.5196509594097733,
                },
              ],
              seed: 100203,
            },
            "100206": {
              set: "three or more",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["13:00"], every: 7 },
                { times: ["21:00"] },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 200,
                  a: 0.25838872021995485,
                  b: 0.7012568395584822,
                },
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 1440,
                  a: 0.2752063113730401,
                  b: 0.3577624021563679,
                },
              ],
              seed: 100206,
            },
            "100209": {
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
                  op: "card button",
                  who: "manager",
                  minutes: 195,
                  a: 0.7163537319283932,
                  b: 0.8153050201945007,
                },
              ],
              seed: 100209,
            },
            "100212": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 680,
                  a: 0.6350388140417635,
                  b: 0.3170149640645832,
                },
              ],
              seed: 100212,
            },
            "100215": {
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
                  op: "batch",
                  who: "owner",
                  minutes: 495,
                  a: 0.25949448393657804,
                  b: 0.1436925616580993,
                },
              ],
              seed: 100215,
            },
            "100218": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 585,
                  a: 0.8852268846239895,
                  b: 0.6116294865496457,
                },
              ],
              seed: 100218,
            },
            "100221": {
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
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 50,
                  a: 0.7869207449257374,
                  b: 0.1177715277299285,
                },
              ],
              seed: 100221,
            },
            "100224": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "manager",
                  minutes: 45,
                  a: 0.25334277586080134,
                  b: 0.4377482726704329,
                },
              ],
              seed: 100224,
            },
            "100227": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 95,
                  a: 0.6824261022266,
                  b: 0.9997504965867847,
                },
              ],
              seed: 100227,
            },
            "100230": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1747,
                  a: 0.6177295851521194,
                  b: 0.18823310476727784,
                },
              ],
              seed: 100230,
            },
            "100233": {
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
                  op: "take back dated",
                  who: "owner",
                  minutes: 105,
                  a: 0.1948898418340832,
                  b: 0.7152886549010873,
                },
              ],
              seed: 100233,
            },
            "100236": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 135,
                  a: 0.833154293242842,
                  b: 0.16183450585231185,
                },
              ],
              seed: 100236,
            },
            "100239": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 2970,
                  a: 0.7286132171284407,
                  b: 0.7018427189905196,
                },
              ],
              seed: 100239,
            },
            "100242": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 180,
                  a: 0.8523413988295943,
                  b: 0.8208882147446275,
                },
              ],
              seed: 100242,
            },
            "100245": {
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
                  op: "remove plan",
                  who: "owner",
                  minutes: 2,
                  a: 0.0012839881237596273,
                  b: 0.09600055543705821,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 5,
                  a: 0.6600348767824471,
                  b: 0.5949393410701305,
                },
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 1530,
                  a: 0.689264313550666,
                  b: 0.29332241229712963,
                },
              ],
              seed: 100245,
            },
            "100248": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2027-01-01",
              steps: [
                {
                  op: "card button",
                  who: "owner",
                  minutes: 2,
                  a: 0.32733432087115943,
                  b: 0.08587021101266146,
                },
              ],
              seed: 100248,
            },
            "100251": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 205,
                  a: 0.7099964348599315,
                  b: 0.03817981225438416,
                },
              ],
              seed: 100251,
            },
            "100254": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 90,
                  a: 0.6179167609661818,
                  b: 0.5368624478578568,
                },
                {
                  op: "take",
                  who: "adder",
                  minutes: 200,
                  a: 0.9613387989811599,
                  b: 0.3064841201994568,
                },
                {
                  op: "card skip button",
                  who: "reader",
                  minutes: 290,
                  a: 0.30629577999934554,
                  b: 0.21224138257093728,
                },
              ],
              seed: 100254,
            },
            "100257": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 480,
                  a: 0.5739506694953889,
                  b: 0.7324386185500771,
                },
              ],
              seed: 100257,
            },
            "100260": {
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
                  op: "telegram",
                  who: "manager",
                  minutes: 2880,
                  a: 0.01238954090513289,
                  b: 0.7523035081103444,
                },
              ],
              seed: 100260,
            },
            "100263": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 20,
                  a: 0.6382497360464185,
                  b: 0.07772121741436422,
                },
              ],
              seed: 100263,
            },
            "100266": {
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
                  op: "web form from the card",
                  who: "owner",
                  minutes: 480,
                  a: 0.972747431602329,
                  b: 0.5063210632652044,
                },
              ],
              seed: 100266,
            },
            "100269": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: false,
              startHour: 22,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1530,
                  a: 0.2999330183956772,
                  b: 0.48737087030895054,
                },
              ],
              seed: 100269,
            },
            "100272": {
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
                  minutes: 315,
                  a: 0.9948089998215437,
                  b: 0.404622180853039,
                },
              ],
              seed: 100272,
            },
            "100275": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 1164,
                  a: 0.3284636128228158,
                  b: 0.8248618913348764,
                },
              ],
              seed: 100275,
            },
            "100278": {
              set: "one from the last dose",
              plans: [{ times: ["20:00"], every: 2 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 1440,
                  a: 0.7749154593329877,
                  b: 0.3822563651483506,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 2,
                  a: 0.16427141381427646,
                  b: 0.11849785386584699,
                },
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 50,
                  a: 0.7248420829419047,
                  b: 0.3774465520400554,
                },
              ],
              seed: 100278,
            },
            "100281": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take all due",
                  who: "owner",
                  minutes: 90,
                  a: 0.7496300367638469,
                  b: 0.7462500964757055,
                },
              ],
              seed: 100281,
            },
            "100284": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 45,
                  a: 0.26955556962639093,
                  b: 0.7115060994401574,
                },
              ],
              seed: 100284,
            },
            "100287": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1485,
                  a: 0.41701361956074834,
                  b: 0.5012754152994603,
                },
              ],
              seed: 100287,
            },
            "100290": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 30,
                  a: 0.8946805021259934,
                  b: 0.3636517331469804,
                },
              ],
              seed: 100290,
            },
            "100293": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 230,
                  a: 0.5096991015598178,
                  b: 0.21406966797076166,
                },
              ],
              seed: 100293,
            },
            "100296": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 1920,
                  a: 0.9332770460750908,
                  b: 0.6798531662207097,
                },
              ],
              seed: 100296,
            },
            "100299": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 97,
                  a: 0.9107343372888863,
                  b: 0.9805074583273381,
                },
              ],
              seed: 100299,
            },
            "100302": {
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
                  op: "card button",
                  who: "owner",
                  minutes: 500,
                  a: 0.45782846841029823,
                  b: 0.6570420525968075,
                },
              ],
              seed: 100302,
            },
            "100305": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 3095,
                  a: 0.9153190234210342,
                  b: 0.5344525838736445,
                },
              ],
              seed: 100305,
            },
            "100308": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 960,
                  a: 0.380540190031752,
                  b: 0.48943070624955,
                },
              ],
              seed: 100308,
            },
            "100311": {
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
                  minutes: 50,
                  a: 0.0401436286047101,
                  b: 0.9396119457669556,
                },
              ],
              seed: 100311,
            },
            "100314": {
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
                  op: "batch named",
                  who: "owner",
                  minutes: 19,
                  a: 0.8126825287472457,
                  b: 0.46475072647444904,
                },
              ],
              seed: 100314,
            },
            "100317": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 95,
                  a: 0.619376766262576,
                  b: 0.2790834344923496,
                },
              ],
              seed: 100317,
            },
            "100320": {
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
                  op: "take back dated",
                  who: "owner",
                  minutes: 60,
                  a: 0.5866436620708555,
                  b: 0.5261617782525718,
                },
              ],
              seed: 100320,
            },
            "100323": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 1575,
                  a: 0.13700967584736645,
                  b: 0.37836630130186677,
                },
              ],
              seed: 100323,
            },
            "100326": {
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
                  op: "web form",
                  who: "owner",
                  minutes: 5,
                  a: 0.084114545956254,
                  b: 0.6709775370545685,
                },
              ],
              seed: 100326,
            },
            "100329": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take back dated",
                  who: "owner",
                  minutes: 582,
                  a: 0.47809357452206314,
                  b: 0.8775731350760907,
                },
              ],
              seed: 100329,
            },
            "100332": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 200,
                  a: 0.43809157120995224,
                  b: 0.7491134679876268,
                },
              ],
              seed: 100332,
            },
            "100335": {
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
                  op: "web form",
                  who: "owner",
                  minutes: 1635,
                  a: 0.10227635898627341,
                  b: 0.6432748397346586,
                },
              ],
              seed: 100335,
            },
            "100338": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 480,
                  a: 0.7430178211070597,
                  b: 0.11076992889866233,
                },
              ],
              seed: 100338,
            },
            "100341": {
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
                  op: "telegram",
                  who: "owner",
                  minutes: 660,
                  a: 0.9576102113351226,
                  b: 0.16706560435704887,
                },
              ],
              seed: 100341,
            },
            "100344": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 15,
                  a: 0.4612620724365115,
                  b: 0.03781009837985039,
                },
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 90,
                  a: 0.2661940997932106,
                  b: 0.27483689156360924,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 90,
                  a: 0.6012179893441498,
                  b: 0.2227431999053806,
                },
              ],
              seed: 100344,
            },
            "100347": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 3 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 227,
                  a: 0.12943579559214413,
                  b: 0.5109689589589834,
                },
              ],
              seed: 100347,
            },
            "100350": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 480,
                  a: 0.7327770013362169,
                  b: 0.2250306464266032,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 245,
                  a: 0.35001416550949216,
                  b: 0.15299586090259254,
                },
              ],
              seed: 100350,
            },
            "100353": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 1747,
                  a: 0.6177295851521194,
                  b: 0.18823310476727784,
                },
              ],
              seed: 100353,
            },
            "100356": {
              set: "one fixed",
              plans: [{ times: ["08:00"] }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 92,
                  a: 0.6930998365860432,
                  b: 0.7097007050178945,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 230,
                  a: 0.9909135825000703,
                  b: 0.8301515399944037,
                },
              ],
              seed: 100356,
            },
            "100359": {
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
                  minutes: 0,
                  a: 0.2114783797878772,
                  b: 0.3352388225030154,
                },
              ],
              seed: 100359,
            },
            "100362": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 3 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1485,
                  a: 0.8988625626079738,
                  b: 0.20109421899542212,
                },
              ],
              seed: 100362,
            },
            "100365": {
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
                  op: "take",
                  who: "owner",
                  minutes: 1440,
                  a: 0.17586405063048005,
                  b: 0.5807763473130763,
                },
              ],
              seed: 100365,
            },
            "100368": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-03-27",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 1485,
                  a: 0.26112470612861216,
                  b: 0.49087884556502104,
                },
              ],
              seed: 100368,
            },
            "100371": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "web form",
                  who: "adder",
                  minutes: 1920,
                  a: 0.018721080850809813,
                  b: 0.37146733747795224,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 15,
                  a: 0.6726103485561907,
                  b: 0.9080757170449942,
                },
              ],
              seed: 100371,
            },
            "100374": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 17,
                  a: 0.9079704023897648,
                  b: 0.06193223246373236,
                },
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 1440,
                  a: 0.32491734554059803,
                  b: 0.6811781479045749,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 480,
                  a: 0.7313670187722892,
                  b: 0.9938516116235405,
                },
              ],
              seed: 100374,
            },
            "100377": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 10,
                  a: 0.5907636191695929,
                  b: 0.8547324340324849,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 480,
                  a: 0.8162677995860577,
                  b: 0.6535277720540762,
                },
              ],
              seed: 100377,
            },
            "100380": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["08:00", "20:00"] },
                { times: ["13:00"], every: 3 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 5,
                  a: 0.461940947920084,
                  b: 0.5405180531088263,
                },
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 200,
                  a: 0.35659030149690807,
                  b: 0.00151734403334558,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 5,
                  a: 0.20177946030162275,
                  b: 0.9814452521968633,
                },
              ],
              seed: 100380,
            },
            "100383": {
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
                  op: "remove plan",
                  who: "owner",
                  minutes: 1487,
                  a: 0.6295099363196641,
                  b: 0.2163266083225608,
                },
                {
                  op: "take named",
                  who: "owner",
                  minutes: 1487,
                  a: 0.06815967382863164,
                  b: 0.7668682304210961,
                },
              ],
              seed: 100383,
            },
            "100386": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-03-28",
              steps: [
                {
                  op: "web form",
                  who: "owner",
                  minutes: 200,
                  a: 0.8684807806275785,
                  b: 0.5405950746499002,
                },
                {
                  op: "take early",
                  who: "owner",
                  minutes: 1440,
                  a: 0.4973029154352844,
                  b: 0.5344996338244528,
                },
                {
                  op: "pause",
                  who: "owner",
                  minutes: 480,
                  a: 0.8259575131814927,
                  b: 0.3022197694517672,
                },
              ],
              seed: 100386,
            },
            "100389": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 22,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "telegram",
                  who: "reader",
                  minutes: 1440,
                  a: 0.41431018989533186,
                  b: 0.7551295002922416,
                },
                {
                  op: "batch",
                  who: "owner",
                  minutes: 0,
                  a: 0.4695988947059959,
                  b: 0.01107034389860928,
                },
              ],
              seed: 100389,
            },
            "100392": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "adder",
                  minutes: 680,
                  a: 0.8021859456785023,
                  b: 0.8615339328534901,
                },
                {
                  op: "clear the history",
                  who: "owner",
                  minutes: 215,
                  a: 0.27208870300091803,
                  b: 0.41317463968880475,
                },
              ],
              seed: 100392,
            },
            "100395": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1440,
                  a: 0.8919710258487612,
                  b: 0.7022493677213788,
                },
              ],
              seed: 100395,
            },
            "100398": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "manager",
                  minutes: 15,
                  a: 0.844658128451556,
                  b: 0.6260209227912128,
                },
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 200,
                  a: 0.7674173505511135,
                  b: 0.24447423755191267,
                },
              ],
              seed: 100398,
            },
            "100401": {
              set: "fixed and from the last dose",
              plans: [
                { times: ["22:00"], byDay: "MO,WE,FR" },
                { times: ["07:30"], every: 4 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 405,
                  a: 0.8366804996039718,
                  b: 0.7650164645165205,
                },
              ],
              seed: 100401,
            },
            "100404": {
              set: "three or more",
              plans: [
                { times: ["08:00"] },
                { times: ["14:00"] },
                { times: ["09:00"], every: 7 },
              ],
              profile: "managed",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 2,
                  a: 0.12912796321325004,
                  b: 0.8077769072260708,
                },
                {
                  op: "health copy",
                  who: "manager",
                  minutes: 135,
                  a: 0.2174929389730096,
                  b: 0.03819051058962941,
                },
              ],
              seed: 100404,
            },
            "100407": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 1 },
                { times: ["21:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-29",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 1507,
                  a: 0.37336709536612034,
                  b: 0.7623606259003282,
                },
              ],
              seed: 100407,
            },
            "100410": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 97,
                  a: 0.7706584965344518,
                  b: 0.8135973091702908,
                },
              ],
              seed: 100410,
            },
            "100413": {
              set: "one fixed",
              plans: [{ times: ["06:00", "12:00", "18:00", "23:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "pause",
                  who: "owner",
                  minutes: 1640,
                  a: 0.5183992721140385,
                  b: 0.9155001423787326,
                },
                {
                  op: "skip and undo",
                  who: "owner",
                  minutes: 15,
                  a: 0.18560683773830533,
                  b: 0.10234661470167339,
                },
              ],
              seed: 100413,
            },
            "100416": {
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
                  op: "delete",
                  who: "owner",
                  minutes: 200,
                  a: 0.9820624925196171,
                  b: 0.32218990777619183,
                },
              ],
              seed: 100416,
            },
            "100419": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "change time",
                  who: "owner",
                  minutes: 400,
                  a: 0.02049952675588429,
                  b: 0.6238482326734811,
                },
                {
                  op: "take",
                  who: "owner",
                  minutes: 3000,
                  a: 0.8590596590656787,
                  b: 0.6013197430875152,
                },
              ],
              seed: 100419,
            },
            "100422": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-12-30",
              steps: [
                {
                  op: "move zone",
                  who: "owner",
                  minutes: 90,
                  a: 0.7263911012560129,
                  b: 0.05571450758725405,
                },
                {
                  op: "remove plan",
                  who: "owner",
                  minutes: 630,
                  a: 0.2821171854157001,
                  b: 0.02511461963877082,
                },
              ],
              seed: 100422,
            },
            "100425": {
              set: "two fixed",
              plans: [{ times: ["07:00"] }, { times: ["09:00"] }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 135,
                  a: 0.4900288595817983,
                  b: 0.6336914224084467,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 15,
                  a: 0.6300339044537395,
                  b: 0.18451389973051846,
                },
              ],
              seed: 100425,
            },
            "100428": {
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
                  op: "take and undo",
                  who: "owner",
                  minutes: 2880,
                  a: 0.49552085041068494,
                  b: 0.22755453712306917,
                },
              ],
              seed: 100428,
            },
            "100431": {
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
                  op: "skip and undo",
                  who: "owner",
                  minutes: 4085,
                  a: 0.26167558622546494,
                  b: 0.09168975567445159,
                },
              ],
              seed: 100431,
            },
            "100434": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 8,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change amount",
                  who: "owner",
                  minutes: 1645,
                  a: 0.7254515832755715,
                  b: 0.6828305525705218,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 45,
                  a: 0.908034942811355,
                  b: 0.5658432096242905,
                },
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 7,
                  a: 0.049944525584578514,
                  b: 0.09689173032529652,
                },
              ],
              seed: 100434,
            },
            "100437": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 137,
                  a: 0.807390799978748,
                  b: 0.6045837169513106,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 20,
                  a: 0.039623766439035535,
                  b: 0.9621446672827005,
                },
              ],
              seed: 100437,
            },
            "100440": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "change amount",
                  who: "owner",
                  minutes: 15,
                  a: 0.5084349249955267,
                  b: 0.954429705394432,
                },
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1535,
                  a: 0.8124741793144494,
                  b: 0.761144048999995,
                },
                {
                  op: "take and undo",
                  who: "manager",
                  minutes: 0,
                  a: 0.0893546452280134,
                  b: 0.9837442715652287,
                },
              ],
              seed: 100440,
            },
            "100443": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "tap on the row",
                  who: "owner",
                  minutes: 2,
                  a: 0.5030175184365362,
                  b: 0.1502000887412578,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 480,
                  a: 0.9190333362203091,
                  b: 0.1574274015147239,
                },
              ],
              seed: 100443,
            },
            "100446": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take",
                  who: "owner",
                  minutes: 225,
                  a: 0.7581587464082986,
                  b: 0.5735546252690256,
                },
                {
                  op: "web form",
                  who: "adder",
                  minutes: 480,
                  a: 0.9177553944755346,
                  b: 0.8975196562241763,
                },
              ],
              seed: 100446,
            },
            "100449": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-12-31",
              steps: [
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 200,
                  a: 0.37402464635670185,
                  b: 0.9548096312209964,
                },
              ],
              seed: 100449,
            },
            "100452": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "managed",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 50,
                  a: 0.8298332139384001,
                  b: 0.42085675639100373,
                },
                {
                  op: "web form for earlier",
                  who: "owner",
                  minutes: 482,
                  a: 0.38237857399508357,
                  b: 0.07749532186426222,
                },
              ],
              seed: 100452,
            },
            "100455": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "managed",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take named",
                  who: "owner",
                  minutes: 90,
                  a: 0.5191827216185629,
                  b: 0.6190673606470227,
                },
                {
                  op: "extra",
                  who: "adder",
                  minutes: 92,
                  a: 0.11542688217014074,
                  b: 0.2863778176251799,
                },
              ],
              seed: 100455,
            },
            "100458": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: true,
              startHour: 22,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "batch",
                  who: "owner",
                  minutes: 190,
                  a: 0.20894148270599544,
                  b: 0.9895345408003777,
                },
                {
                  op: "take early",
                  who: "owner",
                  minutes: 200,
                  a: 0.11885668174363673,
                  b: 0.9361832616850734,
                },
              ],
              seed: 100458,
            },
            "100461": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "managed",
              mirrored: false,
              startHour: 8,
              startDay: "2026-03-26",
              steps: [
                {
                  op: "take back dated",
                  who: "manager",
                  minutes: 415,
                  a: 0.2087447694502771,
                  b: 0.635267231380567,
                },
                {
                  op: "web form",
                  who: "owner",
                  minutes: 90,
                  a: 0.01568739232607186,
                  b: 0.3642921920400113,
                },
              ],
              seed: 100461,
            },
            "100464": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 15,
                  a: 0.7731582142878324,
                  b: 0.02885975269600749,
                },
              ],
              seed: 100464,
            },
            "100467": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 2105,
                  a: 0.9803787760902196,
                  b: 0.558734075864777,
                },
              ],
              seed: 100467,
            },
            "100470": {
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
                  op: "take named",
                  who: "manager",
                  minutes: 480,
                  a: 0.5763892743270844,
                  b: 0.846860425779596,
                },
              ],
              seed: 100470,
            },
            "100473": {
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
                  op: "extra",
                  who: "owner",
                  minutes: 150,
                  a: 0.6434799663256854,
                  b: 0.2229639645665884,
                },
              ],
              seed: 100473,
            },
            "100476": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 14 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [
                {
                  op: "telegram",
                  who: "owner",
                  minutes: 1547,
                  a: 0.06994690303690732,
                  b: 0.017912014620378613,
                },
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 90,
                  a: 0.26035775849595666,
                  b: 0.9641989720985293,
                },
              ],
              seed: 100476,
            },
            "100479": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [],
              seed: 100479,
            },
            "100482": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 5,
                  a: 0.14135818206705153,
                  b: 0.5651853505987674,
                },
              ],
              seed: 100482,
            },
            "100485": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-10-22",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 15,
                  a: 0.973899120464921,
                  b: 0.19798420323058963,
                },
              ],
              seed: 100485,
            },
            "100488": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "take and undo",
                  who: "adder",
                  minutes: 1442,
                  a: 0.9995365259237587,
                  b: 0.7151983904186636,
                },
              ],
              seed: 100488,
            },
            "100491": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 2,
                  a: 0.46461378247477114,
                  b: 0.00962768797762692,
                },
              ],
              seed: 100491,
            },
            "100494": {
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
                  op: "extra",
                  who: "owner",
                  minutes: 662,
                  a: 0.0388891885522753,
                  b: 0.1978697287850082,
                },
              ],
              seed: 100494,
            },
            "100497": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: true,
              startHour: 13,
              startDay: "2026-03-29",
              steps: [],
              seed: 100497,
            },
            "100500": {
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
                  op: "change time",
                  who: "owner",
                  minutes: 110,
                  a: 0.07455963245593011,
                  b: 0.9025367172434926,
                },
                {
                  op: "take named",
                  who: "adder",
                  minutes: 2,
                  a: 0.9868669011630118,
                  b: 0.24046258092857897,
                },
              ],
              seed: 100500,
            },
            "100503": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 10,
              startDay: "2026-07-08",
              steps: [],
              seed: 100503,
            },
            "100506": {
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
                  op: "take back dated",
                  who: "owner",
                  minutes: 2930,
                  a: 0.3506325411144644,
                  b: 0.21717894775792956,
                },
              ],
              seed: 100506,
            },
            "100509": {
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
                  op: "telegram skip",
                  who: "owner",
                  minutes: 705,
                  a: 0.09786645276471972,
                  b: 0.601876754546538,
                },
              ],
              seed: 100509,
            },
            "100512": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [],
              seed: 100512,
            },
            "100515": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: false,
              startHour: 10,
              startDay: "2026-03-29",
              steps: [],
              seed: 100515,
            },
            "100518": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 13,
              startDay: "2026-10-25",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1847,
                  a: 0.5818367907777429,
                  b: 0.39337559160776436,
                },
              ],
              seed: 100518,
            },
            "100521": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "adder",
                  minutes: 200,
                  a: 0.3145829008426517,
                  b: 0.33069443493150175,
                },
              ],
              seed: 100521,
            },
            "100524": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: true,
              startHour: 20,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "edit time a little",
                  who: "owner",
                  minutes: 680,
                  a: 0.38215804216451943,
                  b: 0.5348887925501913,
                },
                {
                  op: "batch named",
                  who: "owner",
                  minutes: 960,
                  a: 0.4869671722408384,
                  b: 0.31250027124769986,
                },
              ],
              seed: 100524,
            },
            "100527": {
              set: "two from the last dose",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["20:00"], every: 7 },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [],
              seed: 100527,
            },
            "100530": {
              set: "fixed and from the last dose",
              plans: [{ times: ["08:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 90,
                  a: 0.6179167609661818,
                  b: 0.5368624478578568,
                },
                {
                  op: "take",
                  who: "adder",
                  minutes: 200,
                  a: 0.9613387989811599,
                  b: 0.3064841201994568,
                },
              ],
              seed: 100530,
            },
            "100533": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "range of past days",
                  who: "owner",
                  minutes: 205,
                  a: 0.49117490416392684,
                  b: 0.9519646463450044,
                },
                {
                  op: "reassign",
                  who: "owner",
                  minutes: 2882,
                  a: 0.931775278178975,
                  b: 0.4123976635746658,
                },
              ],
              seed: 100533,
            },
            "100536": {
              set: "with as needed",
              plans: [
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "telegram skip",
                  who: "owner",
                  minutes: 1705,
                  a: 0.6221068466547877,
                  b: 0.6576165554579347,
                },
              ],
              seed: 100536,
            },
            "100539": {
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
                  op: "extra",
                  who: "manager",
                  minutes: 12,
                  a: 0.33246334712021053,
                  b: 0.2235642436426133,
                },
              ],
              seed: 100539,
            },
            "100542": {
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
                  op: "take early",
                  who: "owner",
                  minutes: 480,
                  a: 0.3133726525120437,
                  b: 0.7019918393343687,
                },
              ],
              seed: 100542,
            },
            "100545": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [],
              seed: 100545,
            },
            "100548": {
              set: "one from the last dose",
              plans: [{ times: ["08:00"], every: 1 }],
              profile: "own",
              mirrored: false,
              startHour: 22,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "import a list",
                  who: "owner",
                  minutes: 907,
                  a: 0.4456250322982669,
                  b: 0.32143019512295723,
                },
                {
                  op: "delete several",
                  who: "owner",
                  minutes: 1440,
                  a: 0.446354559622705,
                  b: 0.5973108529578894,
                },
              ],
              seed: 100548,
            },
            "100551": {
              set: "with as needed",
              plans: [
                { times: ["08:00"] },
                { times: ["09:00"], every: 7 },
                { times: ["09:00"], asNeeded: true },
              ],
              profile: "own",
              mirrored: false,
              startHour: 20,
              startDay: "2026-12-29",
              steps: [
                {
                  op: "extra",
                  who: "adder",
                  minutes: 137,
                  a: 0.3428893010132015,
                  b: 0.010691478848457336,
                },
              ],
              seed: 100551,
            },
            "100554": {
              set: "fixed and from the last dose",
              plans: [{ times: ["21:00"] }, { times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 8,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 1010,
                  a: 0.3105318888556212,
                  b: 0.32146261748857796,
                },
              ],
              seed: 100554,
            },
            "100557": {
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
                  minutes: 660,
                  a: 0.9709886077325791,
                  b: 0.41433453070931137,
                },
                {
                  op: "health copy",
                  who: "owner",
                  minutes: 2,
                  a: 0.19626514799892902,
                  b: 0.011798283783718944,
                },
              ],
              seed: 100557,
            },
            "100560": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 3 }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "add plan",
                  who: "owner",
                  minutes: 0,
                  a: 0.7830340405926108,
                  b: 0.9667276788968593,
                },
              ],
              seed: 100560,
            },
            "100563": {
              set: "two fixed",
              plans: [{ times: ["08:00"] }, { times: ["08:00"], byDay: "WE" }],
              profile: "own",
              mirrored: false,
              startHour: 9,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "skip named",
                  who: "owner",
                  minutes: 200,
                  a: 0.18864006153307855,
                  b: 0.7022695005871356,
                },
              ],
              seed: 100563,
            },
            "100566": {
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
                  op: "take named",
                  who: "owner",
                  minutes: 5,
                  a: 0.7643670893739909,
                  b: 0.2223975530359894,
                },
              ],
              seed: 100566,
            },
            "100569": {
              set: "two from the last dose",
              plans: [
                { times: ["08:00"], every: 7 },
                { times: ["09:00"], every: 7 },
              ],
              profile: "own",
              mirrored: true,
              startHour: 9,
              startDay: "2026-10-23",
              steps: [],
              seed: 100569,
            },
            "100572": {
              set: "one from the last dose",
              plans: [{ times: ["09:00"], every: 7 }],
              profile: "own",
              mirrored: false,
              startHour: 7,
              startDay: "2026-07-08",
              steps: [
                {
                  op: "extra",
                  who: "owner",
                  minutes: 45,
                  a: 0.7424169536679983,
                  b: 0.7215713723562658,
                },
              ],
              seed: 100572,
            },
            "100575": {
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
                  minutes: 430,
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
              seed: 100575,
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
