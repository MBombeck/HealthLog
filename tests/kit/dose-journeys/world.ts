/**
 * Runs a journey (`journey.ts`) through the write paths a person, a phone, a
 * bot and the workers use, and reads every surface that says something about
 * a dose. Nothing here writes an intake row directly.
 *
 * The importing test file mocks `next/headers` and the notification
 * dispatcher, and fakes `Date`.
 */
import { NextRequest } from "next/server";
import { vi } from "vitest";

import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { getMedicationScheduleTool } from "@/lib/mcp/tools/get-medication-schedule";
import { buildMedsTodayBlock } from "@/lib/dashboard/meds-today";
import { runIntakeAutoSkipPass } from "@/lib/jobs/intake-auto-skip";
import { runIntakeAutoTakePass } from "@/lib/jobs/intake-auto-take";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { COMPLIANCE_MEDICATION_INCLUDE } from "@/lib/medications/adherence";
import { buildCompliancePayload } from "@/lib/medications/compliance-payload";
import {
  DOSE_LEDGER_MEDICATION_INCLUDE,
  loadDoseLedger,
} from "@/lib/medications/dose-state/ledger";
import {
  loadNextDoses,
  type NextDose,
} from "@/lib/medications/dose-state/next-dose";
import { cardTakeSlot } from "@/lib/medications/dose-state/pill";
import {
  resolveDoseState,
  resolveLedgerSlot,
  type DoseState,
} from "@/lib/medications/dose-state/resolve";
import { takeFields } from "@/lib/medications/dose-state/take-rule";
import { readTodayIntakes } from "@/lib/medications/intake-today";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { buildCoachSnapshot } from "@/lib/ai/coach/snapshot";
import { restoreIntakeBody } from "@/components/medications/use-medication-intake";
import { collectDoctorReportData } from "@/lib/doctor-report-data";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import { liveActivityEndState } from "@/lib/notifications/live-activity-answered";
import { openActivityDoses } from "@/lib/push-relay/live-activity";
import { selectionFromLeaves } from "@/lib/report-selection/selection";
import { loadRemindableMedications } from "@/lib/medications/scheduling/remindable-medications";
import {
  loadReminderSlots,
  reminderSlotKey,
} from "@/lib/medications/scheduling/reminder-slots";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import {
  markMedicationSkipped,
  markMedicationTaken,
} from "@/lib/telegram-dose-writes";
import { getUserTodayBounds, localHmAsUtc } from "@/lib/tz/local-day";

import { cookieJar } from "../../integration/mock-next-headers";
import { getPrismaClient } from "../../integration/setup";
import type { Journey, Plan, Step } from "./journey";

const MIN = 60_000;
const DAY = 1440 * MIN;
export const STOCK = 1000;

export interface World {
  journey: Journey;
  userId: string;
  medId: string;
  tz: string;
  start: Date;
  plan: Plan;
  /** Set once something ran that changes which doses are expected. */
  replanned: boolean;
  paused: boolean;
  /** Reminders sent so far: when, and for which dose. */
  sent: Array<{ at: Date; slot: Date }>;
  key: number;
}

/** What one step did, for the rules that judge the step itself. */
export interface StepResult {
  /** The rows a person's action wrote, and the dose it named. */
  recorded?: {
    act: "take" | "skip";
    id: string | null;
    already: boolean;
    named: Date | null;
    at: Date;
  };
  status?: number;
  refused?: boolean;
  before?: Surfaces;
  afterUndo?: Surfaces;
  /** The today list as it was before an undone record, and after the undo. */
  listBefore?: Today;
  listAfter?: Today;
  /** Doses open during a watch, and what was sent for them. */
  watched?: { from: Date; to: Date };
}

type AnyHandler = (
  request: NextRequest,
  context: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  handler: unknown,
  method: string,
  path: string,
  body?: unknown,
  params: Record<string, string> = {},
): Promise<{ status: number; data: Record<string, unknown> | null }> {
  const response = await (handler as AnyHandler)(
    new NextRequest(`http://localhost/api/${path}`, {
      method,
      headers: { "content-type": "application/json" },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    }),
    { params: Promise.resolve(params) },
  );
  const json = (await response.json().catch(() => null)) as {
    data?: Record<string, unknown> | null;
  } | null;
  if (response.status >= 500) {
    throw new Error(`${method} ${path} answered ${response.status}`);
  }
  return { status: response.status, data: json?.data ?? null };
}

function schedulesOf(plan: Plan): Record<string, unknown>[] {
  const at = (time: string, more: Record<string, unknown>) => ({
    windowStart: time,
    windowEnd: time,
    timesOfDay: [time],
    ...more,
  });
  switch (plan.kind) {
    case "daily":
      return [
        {
          ...at(plan.times[0]!, { rrule: "FREQ=DAILY" }),
          timesOfDay: plan.times,
        },
      ];
    case "weekdays": {
      const names = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"];
      const days = plan.days.map((d) => names[d]).join(",");
      return [at(plan.time, { rrule: `FREQ=WEEKLY;BYDAY=${days}` })];
    }
    case "rolling":
      return [at(plan.time, { rollingIntervalDays: plan.days })];
    case "cyclic":
      return [
        at(plan.time, {
          rrule: "FREQ=DAILY",
          scheduleType: "CYCLIC",
          cyclicOnWeeks: plan.on,
          cyclicOffWeeks: plan.off,
        }),
      ];
    case "oneShot":
      return [at(plan.time, {})];
    case "asNeeded":
      return [];
    case "pair":
      return plan.plans.flatMap(schedulesOf);
  }
}

function dayKey(at: Date, tz: string): string {
  return at.toLocaleDateString("sv-SE", { timeZone: tz });
}

export async function begin(journey: Journey): Promise<World> {
  const prisma = getPrismaClient();
  const start = new Date(journey.start);
  vi.setSystemTime(start);
  const key = Math.random().toString(36).slice(2);
  const user = await prisma.user.create({
    data: {
      username: key,
      email: `${key}@example.test`,
      timezone: journey.tz,
      locale: "en",
      onboardingCompletedAt: start,
    },
  });
  const session = await prisma.session.create({
    data: { userId: user.id, expiresAt: new Date(+start + 400 * DAY) },
  });
  cookieJar.set("healthlog_session", session.id);
  const { POST } = await import("@/app/api/medications/route");
  const { plan } = journey;
  const made = await call(POST, "POST", "medications", {
    name: "Tablet",
    dose: "1",
    startsOn: dayKey(start, journey.tz),
    ...(plan.kind === "asNeeded" ? { asNeeded: true } : {}),
    ...(plan.kind === "oneShot" ? { oneShot: true } : {}),
    ...(journey.autoTake ? { autoMarkTaken: true } : {}),
    ...(plan.kind === "asNeeded" ? {} : { schedules: schedulesOf(plan) }),
  });
  if (made.status >= 300) {
    throw new Error(`plan refused: ${made.status} ${JSON.stringify(plan)}`);
  }
  const medId = made.data!.id as string;
  await prisma.medicationInventoryItem.create({
    data: {
      userId: user.id,
      medicationId: medId,
      unitsTotal: STOCK,
      unitsRemaining: STOCK,
      createdAt: new Date(+start - 30 * DAY),
    },
  });
  return {
    journey,
    userId: user.id,
    medId,
    tz: journey.tz,
    start,
    plan,
    replanned: false,
    paused: false,
    sent: [],
    key: 0,
  };
}

export async function end(world: World): Promise<void> {
  cookieJar.clear();
  await getPrismaClient().user.delete({ where: { id: world.userId } });
}

export function liveRows(world: World): Promise<MedicationIntakeEvent[]> {
  return getPrismaClient().medicationIntakeEvent.findMany({
    where: { medicationId: world.medId, deletedAt: null },
    orderBy: [{ scheduledFor: "asc" }, { id: "asc" }],
  });
}

/** One dose as a surface shows it. */
export interface Shown {
  at: string;
  state: DoseState;
}

export interface Surfaces {
  now: Date;
  next: Shown | null;
  list: { at: string | null; overdue: boolean };
  mcp: { at: string | null; overdue: boolean };
  dashboard: { at: string | null; overdue: boolean };
  card: Shown | null;
  /** The history: one entry per slot or off-plan dose up to now. */
  history: Array<{
    kind: "slot" | "ad_hoc";
    at: string;
    status: string;
    state: DoseState | null;
    intakeId: string | null;
    takenAt: string | null;
    scheduleId: string | null;
    missedAfter: string | null;
  }>;
  /** Slots and rolling doses the ledger holds as due or overdue. */
  open: string[];
  /** Slots the reminder worker would still ask for, held ones too. */
  asked: string[];
  adherence: { taken: number; missed: number; skipped: number };
}

const iso = (at: Date | string | null | undefined): string | null =>
  at == null ? null : new Date(at).toISOString();

const isPlaceholder = (row: { takenAt: Date | null; skipped: boolean }) =>
  row.takenAt === null && !row.skipped;

/** Every surface that only reads, at the instant the clock is set to. */
export async function surfaces(world: World): Promise<Surfaces> {
  const prisma = getPrismaClient();
  const now = new Date();
  const { userId, tz, medId } = world;
  const medication = await prisma.medication.findUniqueOrThrow({
    where: { id: medId },
    include: DOSE_LEDGER_MEDICATION_INCLUDE,
  });
  const nextOf = (next: NextDose | undefined): Shown | null =>
    next ? { at: iso(next.slotInstant)!, state: next.state } : null;
  const next = nextOf(
    (
      await loadNextDoses({
        userId,
        userTz: tz,
        now,
        medications: [medication],
      })
    ).get(medId),
  );
  const ledger = await loadDoseLedger({
    medication,
    userId,
    userTz: tz,
    from: new Date(+world.start - 20 * DAY),
    to: new Date(+now + 2 * DAY),
    now,
  });
  const reached = ledger.rows.filter(
    (row) => +row.at <= +now || (row.intake && !isPlaceholder(row.intake)),
  );
  const history = reached.map((row) => ({
    kind: row.kind,
    at: iso(row.at)!,
    status: row.status as string,
    state: resolveLedgerSlot(row, now)?.state ?? null,
    intakeId: row.intake?.id ?? null,
    takenAt: iso(row.intake?.takenAt),
    scheduleId: row.band?.scheduleId ?? null,
    missedAfter: iso(row.band?.overdueEnd),
  }));
  const isOpen = (state: DoseState | null | undefined) =>
    state === "due" || state === "overdue";
  const open = [
    ...ledger.rows
      .filter((row) => isOpen(resolveLedgerSlot(row, now)?.state))
      .map((row) => iso(row.at)!),
    ...[...ledger.openRollingBands, ...(ledger.stillOpenRollingBands ?? [])]
      .filter((band) => isOpen(resolveDoseState(band, null, now).state))
      .map((band) => iso(band.at)!),
  ];
  const compliance = await buildCompliancePayload(
    await prisma.medication.findUniqueOrThrow({
      where: { id: medId },
      include: COMPLIANCE_MEDICATION_INCLUDE,
    }),
    userId,
    tz,
  );
  const current = compliance.complianceDisplay?.currentDose;
  const listed = (await buildMedicationsList(userId, tz))[0]!;
  const tool = (await getMedicationScheduleTool.run(
    { userId } as Parameters<typeof getMedicationScheduleTool.run>[0],
    {},
  )) as {
    medications?: Array<{ nextDueAt: string | null; overdue: boolean }>;
  };
  const told = tool.medications?.[0];
  const [remindable] = await loadRemindableMedications(prisma, userId);
  const asked: string[] = [];
  if (remindable) {
    const slots = await loadReminderSlots(prisma, remindable, tz, now);
    for (const slot of slots.remindable) {
      const state = resolveDoseState(
        {
          at: slot.slotInstant,
          onTimeStart: slot.dueAt,
          onTimeEnd: slot.overdueSince,
          overdueEnd: slot.missedAfter,
        } as Parameters<typeof resolveDoseState>[0],
        null,
        now,
      ).state;
      if (
        slot.owed &&
        isOpen(state) &&
        !slots.answered.has(reminderSlotKey(slot))
      ) {
        asked.push(iso(slot.slotInstant)!);
      }
    }
  }
  return {
    now,
    next,
    list: {
      at: iso(listed.nextDueAt as string | null),
      overdue: listed.nextDueOverdue as boolean,
    },
    mcp: { at: iso(told?.nextDueAt), overdue: told?.overdue ?? false },
    dashboard: { at: null, overdue: false },
    card:
      current?.targetAt && current.state
        ? {
            at: iso(current.targetAt)!,
            state: (current.state === "upcoming"
              ? "pending"
              : current.state) as DoseState,
          }
        : null,
    history,
    open: open.sort(),
    asked: asked.sort(),
    adherence: {
      taken: compliance.compliance30.taken,
      missed: compliance.compliance30.missed,
      skipped: compliance.compliance30.skipped,
    },
  };
}

export interface Today {
  rows: Array<{
    id: string;
    at: string;
    status: string;
    state: string | null;
  }>;
  scheduled: number;
  taken: number;
  skipped: number;
  dashboard: { at: string | null; overdue: boolean };
  /** Doses the lock screen would show as open. */
  lock: string[];
}

/** Whether a lock-screen display of this dose is told to end. */
export async function lockEnds(world: World, at: string): Promise<boolean> {
  const state = await liveActivityEndState(world.userId, {
    medicationId: world.medId,
    slotInstant: new Date(at),
  });
  return state !== null;
}

/** What the reports count over the last 30 days. */
export async function reports(world: World) {
  const now = new Date();
  const { userId, medId } = world;
  const data = await collectDoctorReportData(
    userId,
    { start: new Date(+now - 30 * DAY), end: now, days: 30 },
    selectionFromLeaves([
      "MEDICATION_LIST",
      "MEDICATION_ADMINISTRATIONS",
      "MEDICATION_COMPLIANCE",
    ]),
  );
  const given = buildFhirDocumentBundle(data, { insuranceNumber: null })
    .entry.map((entry) => entry.resource)
    .filter((r) => r.resourceType === "MedicationAdministration")
    .map((r) => (r as { status: string }).status);
  const { snapshot } = (await buildCoachSnapshot(userId)) as unknown as {
    snapshot: string | Record<string, unknown>;
  };
  const read = (
    typeof snapshot === "string" ? JSON.parse(snapshot) : snapshot
  ) as {
    compliance?: { scheduled?: Array<{ taken: number; missed: number }> };
  };
  return {
    doctor: data.compliance[medId] ?? null,
    fhir: {
      taken: given.filter((s) => s === "completed").length,
      skipped: given.filter((s) => s === "not-done").length,
    },
    coach: read?.compliance?.scheduled?.[0] ?? null,
  };
}

/** The surfaces that write today's placeholder rows while they read. */
export async function today(world: World): Promise<Today> {
  const now = new Date();
  const block = await buildMedsTodayBlock(
    getPrismaClient(),
    world.userId,
    world.tz,
    now,
  );
  const rows = await readTodayIntakes({
    userId: world.userId,
    userTz: world.tz,
  });
  return {
    rows: rows.map((r) => ({
      id: r.id,
      at: r.scheduledAt,
      status: r.status,
      state: r.state,
    })),
    scheduled: block.scheduledToday,
    taken: block.takenToday,
    skipped: block.skippedToday,
    dashboard: { at: iso(block.nextDueAt), overdue: block.nextDueOverdue },
    lock: (await openActivityDoses(world.userId, now))
      .filter((d) => d.resolved.state !== "pending")
      .map((d) => iso(d.scheduledFor)!),
  };
}

async function record(
  world: World,
  act: "take" | "skip",
  body: Record<string, unknown>,
  named: Date | null,
): Promise<StepResult> {
  const { POST } = await import("@/app/api/medications/[id]/intake/route");
  const { status, data } = await call(
    POST,
    "POST",
    `medications/${world.medId}/intake`,
    body,
    { id: world.medId },
  );
  if (status >= 300) return { status, refused: true };
  return {
    status,
    recorded: {
      act,
      id: (data?.id as string) ?? null,
      already: data?.alreadyTaken === true,
      named,
      at: new Date((body.takenAt as string) ?? Date.now()),
    },
  };
}

async function cardTap(world: World, act: "take" | "skip") {
  const prisma = getPrismaClient();
  const listed = (await buildMedicationsList(world.userId, world.tz))[0]!;
  const payload = await buildCompliancePayload(
    await prisma.medication.findUniqueOrThrow({
      where: { id: world.medId },
      include: COMPLIANCE_MEDICATION_INCLUDE,
    }),
    world.userId,
    world.tz,
  );
  const slot = cardTakeSlot(
    payload.complianceDisplay?.currentDose,
    {
      nextDueAt: listed.nextDueAt as string | null,
      lastTakenAt: listed.lastTakenAt as string | null,
    },
    new Date(),
  );
  const skipped = act === "skip";
  const body = !slot
    ? { skipped }
    : skipped
      ? { skipped, scheduledFor: slot.at.toISOString() }
      : { skipped, ...takeFields(slot.binding, slot.at) };
  const named = slot && (skipped || slot.binding !== "extra") ? slot.at : null;
  return record(world, act, body, named);
}

/** The slot nearest to an instant among those the history and card know. */
async function slotNear(world: World, at: Date): Promise<Date | null> {
  const seen = await surfaces(world);
  const slots = [
    ...seen.history.filter((r) => r.kind === "slot").map((r) => r.at),
    ...(seen.next ? [seen.next.at] : []),
  ].map((s) => new Date(s));
  slots.sort((a, b) => Math.abs(+a - +at) - Math.abs(+b - +at));
  return slots[0] ?? null;
}

async function nthDose(world: World, nth: number) {
  const rows = (await liveRows(world)).filter(
    (r) => (r.takenAt !== null || r.skipped) && !r.autoMissed,
  );
  rows.reverse();
  return rows[nth] ?? null;
}

export async function remove(world: World, id: string): Promise<number> {
  const { DELETE } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  const { status } = await call(
    DELETE,
    "DELETE",
    `medications/${world.medId}/intake/${id}`,
    undefined,
    { id: world.medId, eventId: id },
  );
  return status;
}

async function edit(world: World, id: string, body: unknown) {
  const { PUT } =
    await import("@/app/api/medications/[id]/intake/[eventId]/route");
  return call(PUT, "PUT", `medications/${world.medId}/intake/${id}`, body, {
    id: world.medId,
    eventId: id,
  });
}

async function change(world: World, body: Record<string, unknown>) {
  const { PUT } = await import("@/app/api/medications/[id]/route");
  return call(PUT, "PUT", `medications/${world.medId}`, body, {
    id: world.medId,
  });
}

async function bulk(world: World, entry: Record<string, unknown>) {
  const { POST } = await import("@/app/api/medications/intake/bulk/route");
  const { data } = await call(POST, "POST", "medications/intake/bulk", {
    entries: [{ medicationId: world.medId, ...entry }],
  });
  return (data?.results as Array<{ status: string; id?: string }>)?.[0];
}

async function tick(world: World): Promise<void> {
  const mock = vi.mocked(dispatchNotification);
  mock.mockClear();
  await handleReminderCheck([]);
  for (const [message] of mock.mock.calls) {
    if (message.eventType !== "MEDICATION_REMINDER") continue;
    const slot = (message.metadata as { scheduledAt: string }).scheduledAt;
    world.sent.push({ at: new Date(), slot: new Date(slot) });
  }
}

export async function run(world: World, step: Step): Promise<StepResult> {
  const prisma = getPrismaClient();
  const now = new Date();
  const withUndo = async (
    act: () => Promise<StepResult>,
  ): Promise<StepResult> => {
    const listBefore = await today(world);
    const before = await surfaces(world);
    const result = await act();
    const id = result.recorded?.already ? null : result.recorded?.id;
    if (!id) return result;
    if ((await remove(world, id)) >= 300) return result;
    const listAfter = await today(world);
    const afterUndo = await surfaces(world);
    return { before, afterUndo, listBefore, listAfter };
  };
  switch (step.do) {
    case "wait":
      vi.setSystemTime(new Date(+now + step.min * MIN));
      return {};
    case "until": {
      const [date, time] = step.at.split("T") as [string, string];
      const [hour, minute] = time.split(":").map(Number);
      const noon = new Date(`${date}T12:00:00Z`);
      vi.setSystemTime(localHmAsUtc(noon, world.tz, hour!, minute!));
      return {};
    }
    case "watch": {
      const to = new Date(+now + step.hours * 60 * MIN);
      for (let at = +now; at <= +to; at += 30 * MIN) {
        vi.setSystemTime(new Date(at));
        await tick(world);
      }
      return { watched: { from: now, to } };
    }
    case "tick":
      await tick(world);
      return {};
    case "card":
      return step.undo
        ? withUndo(() => cardTap(world, step.act))
        : cardTap(world, step.act);
    case "log": {
      const takenAt = new Date(+now - step.back * MIN);
      const near =
        step.as === "named" || step.as === "pinned"
          ? await slotNear(world, takenAt)
          : null;
      const body = {
        skipped: false,
        takenAt: takenAt.toISOString(),
        ...(step.as === "extra" ? { extraDose: true } : {}),
        ...(near && step.as === "named"
          ? { scheduledFor: near.toISOString() }
          : {}),
        ...(near && step.as === "pinned"
          ? { forceSlotInstant: near.toISOString() }
          : {}),
      };
      const act = () => record(world, "take", body, near);
      return step.undo ? withUndo(act) : act();
    }
    case "looseSkip": {
      const at = new Date(+now - step.back * MIN + 3_000);
      return record(
        world,
        "skip",
        { skipped: true, scheduledFor: at.toISOString() },
        null,
      );
    }
    case "bulk":
    case "apple": {
      const at = new Date(+now - step.back * MIN);
      const near = step.named ? await slotNear(world, at) : null;
      const id = `probe-${world.key++}-7f1c2a90-3b1e-4f0e-9d53-0a6f5e2b7c11`;
      if (step.do === "apple") {
        await prisma.medication.update({
          where: { id: world.medId },
          data: { externalSource: "APPLE_HEALTH", externalId: world.medId },
        });
      }
      const outcome = await bulk(world, {
        ...(step.act === "take"
          ? { takenAt: at.toISOString() }
          : { skipped: true }),
        ...(near
          ? { scheduledFor: near.toISOString() }
          : step.act === "skip"
            ? { scheduledFor: at.toISOString() }
            : {}),
        ...(step.do === "apple"
          ? { source: "APPLE_HEALTH", externalId: id }
          : { idempotencyKey: id }),
      });
      if (!outcome || !["inserted", "updated"].includes(outcome.status)) {
        return { refused: true };
      }
      return {
        recorded: {
          act: step.act,
          id: outcome.id ?? null,
          already: false,
          named: near,
          at,
        },
      };
    }
    case "telegram": {
      const paused = !(
        await prisma.medication.findUniqueOrThrow({
          where: { id: world.medId },
        })
      ).active;
      if (paused) return { refused: true };
      if (step.act === "take") {
        const { ok } = await markMedicationTaken(
          world.userId,
          world.medId,
          `tg-${world.key++}`,
          "en",
          world.tz,
        );
        return ok
          ? {
              recorded: {
                act: "take",
                id: null,
                already: false,
                named: null,
                at: now,
              },
            }
          : { refused: true };
      }
      await markMedicationSkipped({
        userId: world.userId,
        userTz: world.tz,
        medicationId: world.medId,
        chatId: "1",
        messageId: world.key++,
      });
      return {};
    }
    case "today": {
      const row = (await today(world)).rows[step.nth];
      if (!row) return {};
      const { POST } = await import("@/app/api/medications/intake/route");
      const status = { take: "taken", skip: "skipped", snooze: "snoozed" }[
        step.act
      ];
      const answer = await call(POST, "POST", "medications/intake", {
        intakeId: row.id,
        status,
      });
      if (answer.status >= 300) return { refused: true };
      if (step.act === "snooze") return {};
      return {
        recorded: {
          act: step.act,
          id: (answer.data?.id as string) ?? row.id,
          already: answer.data?.alreadyTaken === true,
          named: new Date(row.at),
          at: now,
        },
      };
    }
    case "autoMiss":
      await runIntakeAutoSkipPass(prisma);
      return {};
    case "autoTake":
      await runIntakeAutoTakePass(prisma);
      return {};
    case "edit": {
      const row = await nthDose(world, step.nth);
      if (!row?.takenAt) return {};
      const at = Math.min(+row.takenAt + step.by * MIN, +now);
      const { status } = await edit(world, row.id, {
        takenAt: new Date(at).toISOString(),
      });
      return { refused: status >= 300 };
    }
    case "toggle": {
      const row = await nthDose(world, step.nth);
      if (!row) return {};
      const { status } = await edit(
        world,
        row.id,
        row.skipped
          ? { skipped: false, takenAt: now.toISOString() }
          : { skipped: true, takenAt: null },
      );
      return { refused: status >= 300 };
    }
    case "move": {
      const row = await nthDose(world, step.nth);
      if (!row?.takenAt) return {};
      if (step.to === "free") {
        const { status } = await edit(world, row.id, {
          forceSlotInstant: null,
        });
        return { refused: status >= 300 };
      }
      const seen = await surfaces(world);
      const slots = [
        ...seen.history.filter((r) => r.kind === "slot").map((r) => r.at),
        ...(seen.next ? [seen.next.at] : []),
      ].sort();
      const own = row.scheduledFor.toISOString();
      const target =
        step.to === "earlier"
          ? slots.filter((s) => s < own).at(-1)
          : slots.find((s) => s > own);
      if (!target) return {};
      const { status } = await edit(world, row.id, {
        forceSlotInstant: target,
      });
      return { refused: status >= 300 };
    }
    case "remove": {
      const row = await nthDose(world, step.nth);
      if (row) await remove(world, row.id);
      return {};
    }
    case "restore": {
      // The web's own undo of a deletion: the dose is written again.
      const row = await nthDose(world, step.nth);
      if (!row) return {};
      const seen = await surfaces(world);
      const own = seen.history.find((r) => r.intakeId === row.id);
      const body = restoreIntakeBody({
        id: row.id,
        takenAt: row.takenAt?.toISOString() ?? null,
        skipped: row.skipped,
        scheduledFor:
          own?.kind === "slot" ? row.scheduledFor.toISOString() : null,
        slotTime: null,
        doseTaken: row.doseTaken ?? null,
        autoMissed: row.autoMissed,
      } as Parameters<typeof restoreIntakeBody>[0]);
      if (!body) return {};
      const listBefore = await today(world);
      const before = await surfaces(world);
      if ((await remove(world, row.id)) >= 300) return { refused: true };
      const back = await record(
        world,
        row.skipped ? "skip" : "take",
        body,
        null,
      );
      if (back.refused) return { refused: true };
      const listAfter = await today(world);
      const afterUndo = await surfaces(world);
      return { before, afterUndo, listBefore, listAfter };
    }
    case "plan": {
      const { status } = await change(world, {
        schedules: schedulesOf(step.plan),
      });
      if (status >= 300) return { refused: true };
      world.plan = step.plan;
      world.replanned = true;
      return {};
    }
    case "pause":
    case "resume": {
      const active = step.do === "resume";
      if (active !== world.paused) return {};
      const { status } = await change(world, { active });
      if (status >= 300) return { refused: true };
      world.paused = !active;
      world.replanned = true;
      return {};
    }
    case "endCourse": {
      const { POST } =
        await import("@/app/api/medications/[id]/courses/end/route");
      const { status } = await call(
        POST,
        "POST",
        `medications/${world.medId}/courses/end`,
        undefined,
        { id: world.medId },
      );
      if (status >= 300) return { refused: true };
      world.paused = true;
      world.replanned = true;
      return {};
    }
    case "travel":
      await prisma.user.update({
        where: { id: world.userId },
        data: { timezone: step.tz },
      });
      world.tz = step.tz;
      world.replanned = true;
      return {};
  }
}

export { getUserTodayBounds };
