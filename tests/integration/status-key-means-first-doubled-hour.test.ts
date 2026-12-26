/**
 * `medication.status-already-taken` promises two things at once. An app that
 * reads the key also takes from it that a dose at a clock time the autumn
 * change repeats is due at the first of its two instants. Published without
 * that, "Skip" on the night of the change could answer another dose.
 *
 * Read the way a dose travels: the next dose and today's list from the
 * schedule, the start of its own window, then a skip through the route the
 * key names. The slot comes from the recurrence engine and the window from
 * `zonedWallClockToUtc`, so both have to mean the same 02:30. The expected
 * instants are written out from the zones' rules, not computed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  GET as listIntakes,
  POST as setStatus,
} from "@/app/api/medications/intake/route";
import { GET as listMedications } from "@/app/api/medications/route";
import { SERVER_FEATURES, type ServerFeature } from "@/lib/server-features";

import { callRoute } from "../kit/call-route";
import { makeMedication, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

interface TodayRow {
  id: string;
  scheduledAt: string;
  slotInstant: string | null;
  dueAt: string | null;
}

const KEY: ServerFeature = "medication.status-already-taken";
const HOUR_MS = 3_600_000;
const prisma = getPrismaClient();

beforeEach(() => truncateAllTables(prisma));
afterEach(() => {
  vi.useRealTimers();
});

describe.runIf(SERVER_FEATURES.includes(KEY))(
  `while ${KEY} is published`,
  () => {
    it.each([
      ["Europe/Berlin", "2027-10-31T00:30:00.000Z", "2027-10-31T00:15:00.000Z"],
      [
        "Australia/Sydney",
        "2027-04-03T15:30:00.000Z",
        "2027-04-03T15:15:00.000Z",
      ],
    ])(
      "a 02:30 dose in %s is due at the first 02:30",
      async (timezone, first, opens) => {
        const slot = new Date(first);
        // Before the first 02:30, on the local day of the change.
        const now = new Date(slot.getTime() - 5 * 60_000);
        vi.useFakeTimers({ now, toFake: ["Date"] });
        const user = await makeUser({ timezone });
        const auth = await makeSession(user);
        await makeMedication(
          user,
          { createdAt: new Date(slot.getTime() - 60 * 24 * HOUR_MS) },
          [
            {
              windowStart: "02:30",
              windowEnd: "02:30",
              timesOfDay: ["02:30"],
              doseWindows: [
                { timeOfDay: "02:30", start: "02:15", end: "02:45" },
              ],
            },
          ],
        );

        const medications = await callRoute<{ nextDueAt: string | null }[]>(
          listMedications,
          { method: "GET", route: "/api/medications", auth },
        );
        const today = await callRoute<TodayRow[]>(listIntakes, {
          method: "GET",
          route: "/api/medications/intake",
          query: { scope: "today" },
          auth,
        });
        expect({
          next: medications.data[0].nextDueAt,
          today: today.data.map((row) => [row.scheduledAt, row.slotInstant]),
          opens: today.data[0].dueAt,
        }).toEqual({
          next: first,
          today: [[first, first]],
          opens,
        });

        const skipped = await callRoute<{ slotInstant: string | null }>(
          setStatus,
          {
            method: "POST",
            route: "/api/medications/intake",
            body: { intakeId: today.data[0].id, status: "skipped" },
            auth,
          },
        );
        expect(skipped.status).toBe(200);
        expect(skipped.data.slotInstant).toBe(first);
        const rows = await prisma.medicationIntakeEvent.findMany({
          where: { skipped: true },
          select: { scheduledFor: true },
        });
        expect(rows).toEqual([{ scheduledFor: slot }]);
      },
    );
  },
);
