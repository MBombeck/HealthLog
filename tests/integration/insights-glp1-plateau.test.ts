/**
 * `GET /api/insights/glp1-plateau`, against Postgres, for a delegate.
 *
 * The plateau note sits on the medication detail page, which a read grant
 * over the whole record opens. A refusal inside a shared record is the
 * grant-loss code, so the route answers at read level over the whole record
 * and still refuses a grant scoped to sections.
 *
 * The finding names its medication by `medicationId`, so a client shows it on
 * that medication's page only. Several running medications give one finding,
 * the one whose dose changed last. All data invented.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET as getPlateau } from "@/app/api/insights/glp1-plateau/route";
import { __resetAllCachesForTests } from "@/lib/cache/server-cache";

import { callRoute, type RouteAuth } from "../kit/call-route";
import {
  makeGrant,
  makeMeasurement,
  makeMedication,
  makeSession,
  makeUser,
} from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();

function plateau(auth: RouteAuth) {
  return callRoute<{
    plateau: { medicationId: string; drug: string; doseValue: number } | null;
    windowDays: number;
  }>(getPlateau, {
    method: "GET",
    route: "/api/insights/glp1-plateau",
    auth,
  });
}

const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(Date.now() - n * DAY);

/** A running GLP-1 medication with one dose step, `doseDays` ago. */
function makeGlp1(
  owner: { id: string },
  name: string,
  doseDays: number,
  overrides: { endsOn?: Date; plannedStep?: Date } = {},
) {
  const { plannedStep, ...course } = overrides;
  return makeMedication(owner, {
    name,
    treatmentClass: "GLP1",
    ...course,
    doseChanges: {
      create: [
        { effectiveFrom: daysAgo(doseDays), doseValue: 5, doseUnit: "mg" },
        ...(plannedStep
          ? [{ effectiveFrom: plannedStep, doseValue: 7.5, doseUnit: "mg" }]
          : []),
      ],
    },
  });
}

/** A weight that holds still over the comparison window. */
async function flatWeight(owner: { id: string }) {
  await makeMeasurement(owner, { value: 90, measuredAt: daysAgo(18) });
  await makeMeasurement(owner, { value: 89.9, measuredAt: daysAgo(2) });
}

beforeEach(async () => {
  await truncateAllTables(prisma);
  __resetAllCachesForTests();
});

describe("GET /api/insights/glp1-plateau", () => {
  it("answers a delegate whose grant over the whole record only reads", async () => {
    const owner = await makeUser();
    const delegate = await makeUser();
    await makeGrant(owner, delegate);
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    const res = await plateau(auth);
    expect(res.status).toBe(200);
    expect(res.data.plateau).toBeNull();
  });

  it("refuses a delegate whose grant covers sections only", async () => {
    const owner = await makeUser();
    const delegate = await makeUser();
    await makeGrant(owner, delegate, {
      access: "MANAGE",
      scopeJson: ["medications"],
    });
    const auth = await makeSession(delegate);
    await switchSessionTo(auth.sessionId, owner.id);

    expect((await plateau(auth)).status).toBe(403);
  });

  it("names the medication whose dose changed last", async () => {
    const owner = await makeUser();
    await makeGlp1(owner, "Semaglutide pen", 60);
    const newer = await makeGlp1(owner, "Tirzepatide pen", 30);
    await makeGlp1(owner, "Liraglutide pen", 45);
    await flatWeight(owner);

    const res = await plateau(await makeSession(owner));
    expect(res.status).toBe(200);
    expect(res.data.plateau).toMatchObject({
      medicationId: newer.id,
      drug: "Tirzepatide",
    });
  });

  it("leaves out a medication whose course is over, its switch still on", async () => {
    const owner = await makeUser();
    const running = await makeGlp1(owner, "Semaglutide pen", 60);
    const over = await makeGlp1(owner, "Tirzepatide pen", 30, {
      endsOn: new Date(`${daysAgo(5).toISOString().slice(0, 10)}T00:00:00Z`),
    });
    expect(over.active).toBe(true);
    await flatWeight(owner);
    const auth = await makeSession(owner);

    expect((await plateau(auth)).data.plateau?.medicationId).toBe(running.id);
    await prisma.medication.update({
      where: { id: running.id },
      data: { active: false },
    });
    expect((await plateau(auth)).data.plateau).toBeNull();
  });

  it("judges the dose in effect, not a step planned ahead", async () => {
    const owner = await makeUser();
    const med = await makeGlp1(owner, "Tirzepatide pen", 30, {
      plannedStep: daysAgo(-7),
    });
    await flatWeight(owner);

    const res = await plateau(await makeSession(owner));
    expect(res.data.plateau).toMatchObject({
      medicationId: med.id,
      doseValue: 5,
    });
  });
});
