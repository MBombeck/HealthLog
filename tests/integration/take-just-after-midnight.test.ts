/**
 * A take ten minutes after midnight, with last evening's 23:30 dose open,
 * answers that dose and not the one of the coming evening. One dose a day, so
 * every take control has exactly two slots to confuse.
 *
 * End to end for each control: the real reads give the page its state, the
 * control's own functions build the request, the real route answers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET as listGET } from "@/app/api/medications/route";
import { GET as summaryGET } from "@/app/api/medications/compliance/route";
import { GET as detailGET } from "@/app/api/medications/[id]/compliance/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { deriveDueMedications } from "@/components/medications/take-all-due";
import { cardIntakeBody } from "@/components/medications/use-medication-intake";
import {
  cardTakeSlot,
  type ResolvedDoseWire,
} from "@/lib/medications/dose-state/pill";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const prisma = getPrismaClient();
const ZONE = "Europe/Berlin";
/** 23:30 on 9 December and 00:10 on 10 December, Berlin. */
const LAST_EVENING = "2026-12-09T22:30:00.000Z";
const JUST_AFTER_MIDNIGHT = new Date("2026-12-09T23:10:00.000Z");
const BEFORE_THE_DOSE = new Date("2026-12-09T21:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));
afterEach(() => {
  vi.useRealTimers();
});

async function setup(reminderRow: boolean) {
  vi.useFakeTimers({ now: JUST_AFTER_MIDNIGHT, toFake: ["Date"] });
  const user = await makeUser({ timezone: ZONE });
  const auth = await makeSession(user);
  const medication = await makeMedication(
    user,
    { createdAt: new Date("2026-12-01T00:00:00.000Z") },
    [
      {
        windowStart: "23:30",
        windowEnd: "23:30",
        timesOfDay: ["23:30"],
        scheduleType: "SCHEDULED",
      },
    ],
  );
  if (reminderRow) {
    // The open row the reminder worker leaves behind for the dose.
    await prisma.medicationIntakeEvent.create({
      data: {
        userId: user.id,
        medicationId: medication.id,
        scheduledFor: new Date(LAST_EVENING),
        source: "REMINDER",
      },
    });
  }
  return { user, auth, medication };
}

interface ComplianceRead {
  complianceDisplay: { currentDose: ResolvedDoseWire };
}

type Setup = Awaited<ReturnType<typeof setup>>;

async function readPage({ auth, medication }: Setup) {
  const list = await callRoute<Parameters<typeof deriveDueMedications>[0]>(
    listGET,
    { method: "GET", route: "/api/medications", auth },
  );
  const detail = await callRoute<ComplianceRead>(detailGET, {
    method: "GET",
    route: "/api/medications/{id}/compliance",
    params: { id: medication.id },
    auth,
  });
  const summary = await callRoute<
    (ComplianceRead & { medicationId: string })[]
  >(summaryGET, {
    method: "GET",
    route: "/api/medications/compliance",
    auth,
  });
  expect([list.status, detail.status, summary.status]).toEqual([200, 200, 200]);
  const row = summary.data.find((m) => m.medicationId === medication.id);
  // The card and the table read the list's summary, the detail page its own.
  expect(row?.complianceDisplay.currentDose).toEqual(
    detail.data.complianceDisplay.currentDose,
  );
  return {
    list: list.data,
    dose: detail.data.complianceDisplay.currentDose,
  };
}

async function post(
  { auth, medication }: Setup,
  body: Record<string, unknown>,
): Promise<void> {
  const res = await callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: medication.id },
    body,
    auth,
  });
  expect(res.status).toBe(201);
}

async function takenSlots({ medication }: Setup) {
  const rows = await prisma.medicationIntakeEvent.findMany({
    where: { medicationId: medication.id, takenAt: { not: null } },
    select: { scheduledFor: true },
  });
  return rows.map((r) => r.scheduledFor.toISOString());
}

describe.each([
  ["with the reminder's open row", true],
  ["without a stored row", false],
])("a take at 00:10 answers the open 23:30 dose, %s", (_name, reminderRow) => {
  it("from the card, the table row and the detail page", async () => {
    const s = await setup(reminderRow);
    const { list, dose } = await readPage(s);
    // All three call `cardTakeSlot` with these two reads.
    const slot = cardTakeSlot(dose, list[0], JUST_AFTER_MIDNIGHT);
    expect(slot?.at.toISOString()).toBe(LAST_EVENING);
    await post(s, cardIntakeBody(false, slot));
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });

  it("from a card whose dose state has not loaded", async () => {
    const s = await setup(reminderRow);
    const { list } = await readPage(s);
    const slot = cardTakeSlot(null, list[0], JUST_AFTER_MIDNIGHT);
    await post(s, cardIntakeBody(false, slot));
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });

  it("from a page left open since the evening", async () => {
    const s = await setup(reminderRow);
    vi.setSystemTime(BEFORE_THE_DOSE);
    const { list, dose } = await readPage(s);
    vi.setSystemTime(JUST_AFTER_MIDNIGHT);
    const slot = cardTakeSlot(dose, list[0], JUST_AFTER_MIDNIGHT);
    await post(s, cardIntakeBody(false, slot));
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });

  it("from taking all that is due", async () => {
    const s = await setup(reminderRow);
    const { list, dose } = await readPage(s);
    const due = deriveDueMedications(list, {
      now: JUST_AFTER_MIDNIGHT,
      tz: ZONE,
      currentDoseById: new Map([[s.medication.id, dose]]),
    });
    expect(due.map((d) => d.scheduledFor?.toISOString())).toEqual([
      LAST_EVENING,
    ]);
    await post(s, { skipped: false, scheduledFor: LAST_EVENING });
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });

  it("from a take that names no slot", async () => {
    const s = await setup(reminderRow);
    await post(s, { skipped: false });
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });

  it.each([
    ["the message names its dose", true],
    ["the button names it itself", false],
  ])("from the reminder's Telegram button, when %s", async (_n, known) => {
    const s = await setup(reminderRow);
    const schedule = await prisma.medicationSchedule.findFirstOrThrow({
      where: { medicationId: s.medication.id },
    });
    if (known) {
      await prisma.telegramReminderMessage.create({
        data: {
          recipientUserId: s.user.id,
          medicationId: s.medication.id,
          scheduleId: schedule.id,
          chatId: "1",
          messageId: 7,
          date: "2026-12-09",
          timeOfDay: "23:30",
          phase: "GREEN",
        },
      });
    }
    const answer = await markMedicationTaken(
      s.user.id,
      s.medication.id,
      "telegram:cb:1:7",
      "en",
      ZONE,
      {
        chatId: "1",
        messageId: 7,
        dose: known ? null : { date: "2026-12-09", timeOfDay: "23:30" },
      },
    );
    expect(answer.ok).toBe(true);
    expect(await takenSlots(s)).toEqual([LAST_EVENING]);
  });
});
