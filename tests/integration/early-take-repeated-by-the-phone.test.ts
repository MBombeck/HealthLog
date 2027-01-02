/**
 * The next dose of a plan counted from the last one is ticked on the web hours
 * early, and the phone sends the same dose from its queue. The plan has moved
 * on by then and knows that time no more: the phone's take was refused or
 * stored as a second dose. It is the same one, and says when it was taken.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as rowPOST } from "@/app/api/medications/intake/route";
import { POST as intakePOST } from "@/app/api/medications/[id]/intake/route";
import { POST as bulkPOST } from "@/app/api/medications/intake/bulk/route";
import { callRoute } from "../kit/call-route";
import {
  at,
  daily,
  fromLast,
  run,
  start,
  type Journey,
  type Plan,
} from "../kit/dose-journey";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const SLOT = "7 08:00";
const before = (minutes: number) => new Date(+at(SLOT) - minutes * 60_000);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const post = (j: Journey, body: Record<string, unknown>) =>
  callRoute(intakePOST, {
    method: "POST",
    route: "/api/medications/{id}/intake",
    params: { id: j.medicationId },
    auth: j.auth,
    body: { skipped: false, ...body },
  });
const bulk = async (j: Journey, entry: Record<string, unknown>) => {
  const res = await callRoute(bulkPOST, {
    method: "POST",
    route: "/api/medications/intake/bulk",
    auth: j.auth,
    body: {
      entries: [
        {
          medicationId: j.medicationId,
          skipped: false,
          idempotencyKey: "from-the-queue",
          scheduledFor: at(SLOT),
          ...entry,
        },
      ],
    },
  });
  return (
    res.data as {
      entries: Array<{ status: string; reason?: string; takenAt?: string }>;
    }
  ).entries[0]!;
};

const taken = (j: Journey) =>
  prisma.medicationIntakeEvent.findMany({
    where: {
      medicationId: j.medicationId,
      deletedAt: null,
      takenAt: { gte: at("6 22:00") },
    },
  });

const TICKS: Record<string, (j: Journey, now: Date) => Promise<unknown>> = {
  "the row": async (j, now) => {
    await j.asked(now);
    const row = await prisma.medicationIntakeEvent.findFirst({
      where: { medicationId: j.medicationId, scheduledFor: at(SLOT) },
    });
    return row
      ? callRoute(rowPOST, {
          method: "POST",
          route: "/api/medications/intake",
          auth: j.auth,
          body: { intakeId: row.id, status: "taken" },
        })
      : post(j, { takenAt: now, forceSlotInstant: at(SLOT) });
  },
  "its name": (j, now) => post(j, { takenAt: now, scheduledFor: at(SLOT) }),
  "its pin": (j, now) => post(j, { takenAt: now, forceSlotInstant: at(SLOT) }),
};

const PLANS: Array<[string, Plan[], string[]]> = [
  ["alone", [fromLast(3, "08:00")], ["1 08:00", "4 08:00"]],
  [
    "beside a daily one",
    [fromLast(3, "08:00"), daily("21:00")],
    ["1 08:00", "4 08:00", ...run("21:00", 1, 6)],
  ],
];

describe.each(PLANS)("every 3 days %s", (_name, plans, doses) => {
  describe.each(Object.keys(TICKS))("ticked by %s", (tick) => {
    // The phone's own take: before the web's, after it, at the very time the dose
    // is planned for, which reads as its name or as none, and past it.
    it.each(
      [40, 120, 200].flatMap((early) =>
        [early + 10, early - 5, 0, -30].map((phone) => [early, phone] as const),
      ),
    )("%s min early, the phone's at %s", async (early, phone) => {
      const j = await start(plans, doses);
      vi.setSystemTime(before(early));
      await TICKS[tick]!(j, before(early));
      const [first, ...none] = await taken(j);
      expect(none).toEqual([]);
      expect(first!.scheduledFor).toEqual(at(SLOT));
      const recorded = first!.takenAt!.toISOString();

      vi.setSystemTime(before(-45));
      const takenAt = before(phone);
      const named = await post(j, { takenAt, scheduledFor: at(SLOT) });
      expect(named.data).toMatchObject({
        alreadyTaken: true,
        id: first!.id,
        takenAt: recorded,
      });
      const pinned = await post(j, { takenAt, forceSlotInstant: at(SLOT) });
      expect(pinned.status).toBe(422);
      expect(pinned.meta).toMatchObject({
        errorCode: "medications.intake.force_slot.occupied",
      });
      expect(await bulk(j, { takenAt })).toMatchObject({
        status: "alreadyTaken",
        takenAt: recorded,
      });
      expect(
        await bulk(j, {
          takenAt,
          forceSlotInstant: at(SLOT),
          idempotencyKey: "pinned-in-the-queue",
        }),
      ).toMatchObject({ status: "skipped", reason: "force_slot_occupied" });
      // The web's own take once more, its answer lost on the way.
      const again = await post(j, {
        takenAt: first!.takenAt,
        forceSlotInstant: at(SLOT),
      });
      expect(again.data).toMatchObject({ alreadyTaken: true, id: first!.id });
      expect(await taken(j)).toHaveLength(1);

      // A second one on purpose stays possible.
      await post(j, { takenAt: before(-40), extraDose: true });
      expect(await taken(j)).toHaveLength(2);
    });
  });
});
