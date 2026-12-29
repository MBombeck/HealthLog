/**
 * The saved report selection is the scope the FHIR API, the MCP report and
 * the scheduled report send without asking anybody, so it is the owner's. A
 * manager's export of the same record leaves it, and the practice name, as
 * they were; a managed profile's guardian stands in for its owner.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST } from "@/app/api/export/health-record/route";

import { callRoute } from "../kit/call-route";
import { makeGrant, makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const OWNERS_CHOICE = {
  v: 2,
  leaves: ["WEIGHT"],
  format: "pdf",
  rangeDays: 90,
  includeCharts: true,
};

beforeEach(async () => {
  await truncateAllTables(prisma);
});

async function exportAs(managedProfileAt: Date | null) {
  const owner = await makeUser({
    managedProfileAt,
    lastReportPracticeName: "Owner's practice",
    reportSelectionJson: OWNERS_CHOICE,
  });
  const manager = await makeUser();
  await makeGrant(owner, manager, { access: "MANAGE" });
  const auth = await makeSession(manager);
  await switchSessionTo(auth.sessionId, owner.id);
  const res = await callRoute(POST, {
    method: "POST",
    route: "/api/export/health-record",
    body: {
      format: "fhir",
      selection: { v: 2, leaves: ["MOOD"] },
      practiceName: "Manager's practice",
    },
    auth,
  });
  expect(res.status).toBe(200);
  const read = (id: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id },
      select: { lastReportPracticeName: true, reportSelectionJson: true },
    });
  return { record: await read(owner.id), manager: await read(manager.id) };
}

describe("what an export under a grant remembers", () => {
  it("leaves an adult owner's selection and practice name alone", async () => {
    const { record, manager } = await exportAs(null);
    expect(record).toEqual({
      lastReportPracticeName: "Owner's practice",
      reportSelectionJson: OWNERS_CHOICE,
    });
    // And does not land on the manager's own record in its place.
    expect(manager.reportSelectionJson).toBeNull();
  });

  it("remembers a guardian's choice for the managed profile", async () => {
    const { record } = await exportAs(new Date());
    expect(record.lastReportPracticeName).toBe("Manager's practice");
    expect(record.reportSelectionJson).toMatchObject({ leaves: ["MOOD"] });
  });
});
