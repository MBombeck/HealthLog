/**
 * A plan counted from the last dose reads the same on the card, the goal, the
 * doctor report and in the Coach's snapshot, also when that dose lies before
 * the window: the last three read the window's doses alone and lost the one
 * the plan counts from.
 */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { getPrismaClient, truncateAllTables } from "./setup";

const { COMPLIANCE_MEDICATION_INCLUDE } =
  await import("@/lib/medications/adherence");
const { buildCompliancePayload } =
  await import("@/lib/medications/compliance-payload");
const { buildTargetsResponse } = await import("@/lib/targets/build-response");
const { collectDoctorReportData } = await import("@/lib/doctor-report-data");
const { buildCoachSnapshot } = await import("@/lib/ai/coach/snapshot");
const { selectionFromLeaves } =
  await import("@/lib/report-selection/selection");

const DAY = 86_400_000;
const TZ = "Europe/Berlin";
const NOW = new Date("2026-07-27T12:00:00Z");

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  await truncateAllTables(getPrismaClient());
});

afterEach(() => {
  vi.useRealTimers();
});

it.each([
  // [days since the last weekly injection, taken and missed over 30 days]
  [33, { taken: 0, missed: 1 }],
  [20, { taken: 2, missed: 1 }],
])("a weekly injection last given %i days ago", async (gap, expected) => {
  const prisma = getPrismaClient();
  const user = await prisma.user.create({
    data: {
      username: "rolling-rate",
      email: "rolling-rate@example.test",
      timezone: TZ,
      locale: "en",
    },
  });
  const takes = [0, 7, 14, 21].map(
    (d) => new Date(Date.parse("2026-07-27T07:00:00Z") - (gap + d) * DAY),
  );
  const medication = await prisma.medication.create({
    data: {
      userId: user.id,
      name: "Weekly",
      dose: "1",
      active: true,
      startsOn: new Date("2026-03-01T00:00:00Z"),
      createdAt: new Date("2026-03-01T00:00:00Z"),
      schedules: {
        create: {
          windowStart: "09:00",
          windowEnd: "09:00",
          timesOfDay: ["09:00"],
          scheduleType: "SCHEDULED",
          rollingIntervalDays: 7,
        },
      },
      intakeEvents: {
        create: takes.map((at) => ({
          userId: user.id,
          scheduledFor: at,
          takenAt: at,
          source: "WEB" as const,
        })),
      },
    },
    include: COMPLIANCE_MEDICATION_INCLUDE,
  });

  const { compliance30 } = await buildCompliancePayload(
    medication,
    user.id,
    TZ,
  );
  expect(compliance30).toMatchObject(expected);

  const { targets } = await buildTargetsResponse(user);
  expect(
    targets.find((t) => t.type === "MEDICATION_COMPLIANCE")?.average30,
  ).toBe(compliance30.rate);

  const report = await collectDoctorReportData(
    user.id,
    { start: new Date(NOW.getTime() - 30 * DAY), end: NOW, days: 30 },
    selectionFromLeaves(["MEDICATION_LIST", "MEDICATION_COMPLIANCE"]),
  );
  expect(report.compliance).toMatchObject({ [medication.id]: expected });

  const { sections } = await buildCoachSnapshot(user.id, {
    window: "last30days",
  });
  expect(sections.compliance).toMatchObject({ scheduled: [expected] });
});
