/**
 * A plan counted from the last take, with a dose window of its own (08:00 to
 * 09:00), and a dose taken before that window opens. The take is the dose: it
 * is stored, its slot is answered, and nothing asks for it again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST } from "@/app/api/medications/[id]/intake/route";
import { GET as historyGET } from "@/app/api/medications/[id]/dose-history/route";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

const prisma = getPrismaClient();
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const FIRST = new Date("2026-10-05T08:00:00.000Z");

beforeEach(() => truncateAllTables(prisma));
afterEach(() => vi.useRealTimers());

/** The first dose on FIRST, then one tap `hoursEarly` before the next. */
async function takeEarly(days: number, hoursEarly: number) {
  vi.useFakeTimers({ now: FIRST, toFake: ["Date"] });
  const user = await makeUser({ timezone: "UTC" });
  const auth = await makeSession(user);
  const medication = await makeMedication(
    user,
    { createdAt: new Date(FIRST.getTime() - DAY) },
    [
      {
        windowStart: "08:00",
        windowEnd: "08:00",
        timesOfDay: ["08:00"],
        scheduleType: "SCHEDULED",
        rollingIntervalDays: days,
        doseWindows: [{ timeOfDay: "08:00", start: "08:00", end: "09:00" }],
      },
    ],
  );
  await prisma.medicationIntakeEvent.create({
    data: {
      userId: user.id,
      medicationId: medication.id,
      scheduledFor: FIRST,
      takenAt: FIRST,
      source: "WEB",
    },
  });
  const due = new Date(FIRST.getTime() + days * DAY);
  const takenAt = new Date(due.getTime() - hoursEarly * HOUR);
  vi.setSystemTime(takenAt);
  await callRoute(POST as never, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: medication.id },
    body: {
      skipped: false,
      takenAt: takenAt.toISOString(),
      scheduledFor: due.toISOString(),
      idempotencyKey: "early-take",
    },
    auth,
    contract: { skip: "p" },
  });
  // Two hours after the dose was due, or after the take if that was later.
  vi.setSystemTime(
    new Date(Math.max(due.getTime(), takenAt.getTime()) + 2 * HOUR),
  );
  return { user, auth, medication, takenAt };
}

describe("a dose taken before its own window opens", () => {
  it.each([
    [7, 2],
    [7, 20],
    [7, -22],
    [6, 5],
    [5, 2],
    [4, 2],
    [3, 0.5],
    [3, -22],
    [2, 2],
    [2, -22],
  ])("answers its slot: every %s days, %s hours early", async (days, early) => {
    const { user, auth, medication, takenAt } = await takeEarly(days, early);
    const history = await callRoute<{
      rows: { kind: string; at: string; status?: string }[];
    }>(historyGET as never, {
      method: "GET",
      route: "/api/medications/{id}/dose-history",
      params: { id: medication.id },
      query: {
        from: new Date(FIRST.getTime() + HOUR).toISOString(),
        to: new Date().toISOString(),
      },
      auth,
      contract: { skip: "p" },
    });
    const card = (await buildMedicationsList(user.id, "UTC")).find(
      (m) => m.id === medication.id,
    ) as unknown as { nextDueAt: string; nextDueOverdue: boolean };
    expect({
      kinds: history.data?.rows.map((row) => row.kind),
      nextIsAfterTheTake:
        new Date(card.nextDueAt).getTime() > takenAt.getTime(),
      overdue: card.nextDueOverdue,
    }).toEqual({ kinds: ["slot"], nextIsAfterTheTake: true, overdue: false });
  });

  it.each([
    [2, 0.5],
    [2, 20],
    [3, 0.5],
    [3, 30],
    [4, 26],
  ])("is stored: every %s days, %s hours early", async (days, early) => {
    const { medication, takenAt } = await takeEarly(days, early);
    const takes = await prisma.medicationIntakeEvent.findMany({
      where: {
        medicationId: medication.id,
        deletedAt: null,
        takenAt: { gt: FIRST },
      },
      select: { takenAt: true },
    });
    expect(takes).toEqual([{ takenAt }]);
  });
});
