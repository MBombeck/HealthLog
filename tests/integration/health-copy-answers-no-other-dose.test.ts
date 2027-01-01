/**
 * A dose recorded by hand comes a second time from Apple Health, minutes off.
 * Beside a second plan counted from the last dose the copy answered that one
 * too: the list left it out and no reminder came for a dose nobody took.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));
vi.mock("@/lib/notifications/dispatcher", () => ({
  dispatchNotification: vi.fn(async () => ({
    dispatched: true,
    channelsAttempted: 1,
    channelsSucceeded: 1,
  })),
}));

import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { handleReminderCheck } from "@/lib/jobs/reminder/medication-reminder-check";
import { buildMedicationsList } from "@/lib/medications/list-read";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TZ = "Europe/Berlin";
/** A local time in July 2026. */
const at = (day: number, time: string) =>
  new Date(`2026-07-${String(day).padStart(2, "0")}T${time}:00+02:00`);
const weekly = (time: string) => ({
  windowStart: time,
  windowEnd: time,
  timesOfDay: [time],
  rollingIntervalDays: 7,
});

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(getPrismaClient());
});
afterEach(() => {
  vi.useRealTimers();
});

it.each([
  // Within minutes it is the dose recorded here, later one of its own.
  ["08:02", "updated"],
  ["08:04", "updated"],
  ["08:12", "inserted"],
  ["08:27", "inserted"],
])(
  "leaves the 09:00 dose open after a copy taken at %s",
  async (copied, answer) => {
    vi.setSystemTime(at(1, "00:00"));
    const user = await makeUser({ timezone: TZ });
    const auth = await makeSession(user);
    const { id } = await makeMedication(
      user,
      {
        startsOn: at(1, "02:00"),
        createdAt: at(1, "00:00"),
        externalSource: "APPLE_HEALTH",
        externalId: "health-medication",
      },
      [weekly("08:00"), weekly("09:00")],
    );
    const take = async (now: Date, slot: Date) => {
      vi.setSystemTime(now);
      const { status } = await callRoute(intakePOST, {
        method: "POST",
        route: "/api/medications/{id}/intake",
        params: { id },
        auth,
        body: {
          takenAt: now.toISOString(),
          skipped: false,
          scheduledFor: slot.toISOString(),
        },
      });
      expect(status).toBe(201);
    };
    await take(at(1, "08:00"), at(1, "08:00"));
    await take(at(1, "09:00"), at(1, "09:00"));
    await take(at(8, "08:02"), at(8, "08:00"));

    vi.setSystemTime(at(8, "08:55"));
    const takenAt = at(8, copied).toISOString();
    const { data } = await callRoute<{ entries: { status: string }[] }>(
      bulkPOST,
      {
        method: "POST",
        route: "/api/medications/intake/bulk",
        auth,
        body: {
          entries: [
            {
              medicationId: id,
              skipped: false,
              source: "APPLE_HEALTH",
              externalId: "health-dose",
              idempotencyKey: "health-dose",
              takenAt,
              scheduledFor: takenAt,
            },
          ],
        },
      },
    );
    expect(data?.entries[0]?.status).toBe(answer);

    vi.setSystemTime(at(8, "09:10"));
    const [listed] = await buildMedicationsList(user.id, TZ);
    expect(new Date(listed!.nextDueAt as string)).toEqual(at(8, "09:00"));
    vi.mocked(dispatchNotification).mockClear();
    await handleReminderCheck([]);
    expect(
      vi
        .mocked(dispatchNotification)
        .mock.calls.map(([{ metadata }]) => metadata!.scheduledAt),
    ).toEqual([at(8, "09:00").toISOString()]);
  },
);
