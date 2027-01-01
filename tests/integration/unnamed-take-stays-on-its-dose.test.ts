/**
 * A late take that names no dose, on a medication with two plans, is stored on
 * its dose, and nothing asks for that dose any more. The window of a plan on
 * fixed weekdays is a day wide: the take stored on Sunday 08:00 was read by the
 * clock as Monday's 09:00 dose. The list asked for Sunday's, and Monday's was
 * gone.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

process.env.API_TOKEN_HMAC_KEY ??=
  "test-hmac-key-unnamed-take-stays-32-bytes-min-123456789";

vi.mock("@/lib/notifications/medication-intake-sync", () => ({
  queueMedicationIntakeSync: () => {},
}));

import { POST as ingestPOST } from "@/app/api/ingest/medication/route";
import { markMedicationTaken } from "@/lib/telegram-dose-writes";
import { callRoute } from "../kit/call-route";
import {
  at,
  clockOf,
  daily,
  later,
  naming,
  onDays,
  run,
  start,
  type Journey,
} from "../kit/dose-journey";
import { makeToken } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  await truncateAllTables(prisma);
});
afterEach(() => {
  vi.useRealTimers();
});

const WAYS: Record<string, (j: Journey, when: string) => Promise<unknown>> = {
  page: (j, when) => j.take("page", when),
  batch: (j, when) => j.take("batch", when),
  telegram: (j, when) => {
    vi.setSystemTime(at(when));
    return markMedicationTaken(
      j.user.id,
      j.medicationId,
      `tap-${when}`,
      "en",
      "Europe/Berlin",
    );
  },
  ingest: async (j, when) => {
    vi.setSystemTime(at(when));
    const res = await callRoute(ingestPOST, {
      method: "POST",
      route: "/api/ingest/medication",
      auth: await makeToken(j.user, {
        permissions: [
          "medication:ingest",
          `medication:${j.medicationId}:ingest`,
        ],
      }),
      body: { medicationName: "Tablet", idempotencyKey: `box-${when}` },
    });
    expect(res.status).toBeLessThan(300);
  },
};

// 5 July 2026 is a Sunday: of the plan on fixed days nothing is due.
const PLANS = [
  ["Mondays and Thursdays 09:00", onDays("MO,TH", "09:00"), ["2 09:00"]],
  ["daily 09:00", daily("09:00"), run("09:00", 1, 4)],
  ["daily 20:00", daily("20:00"), run("20:00", 1, 4)],
] as const;

describe.each(Object.keys(WAYS))("recorded by %s", (way) => {
  it.each(PLANS)("08:00 daily and %s", async (_name, other, taken) => {
    for (const time of ["08:20", "09:55", "10:00"]) {
      await truncateAllTables(prisma);
      const j = await start(
        [daily("08:00"), other],
        [...run("08:00", 1, 4), ...taken],
      );
      const when = `5 ${time}`;
      await WAYS[way]!(j, when);
      const [row, ...more] = await prisma.medicationIntakeEvent.findMany({
        where: { deletedAt: null, takenAt: { gte: at("5 00:00") } },
      });
      expect(more).toEqual([]);
      const dose = clockOf(row!.scheduledFor);
      const both = ["5 08:00", "5 09:00"];
      expect(other === PLANS[1][1] ? both : ["5 08:00"], when).toContain(dose);
      for (const minutes of [0, 1, 35, 120, 600]) {
        const asked = await j.asked(later(when, minutes));
        expect(naming(asked, dose), `${when} +${minutes}`).toEqual([]);
      }
      // The other plan's next dose is still asked for.
      const next = `${other === PLANS[2][1] ? 5 : 6} ${other.times[0]}`;
      const asked = await j.asked(later(next, 5));
      expect(naming(asked, next), when).toContain("slots");
      expect(asked.today, when).toContain(next);
    }
  });
});
