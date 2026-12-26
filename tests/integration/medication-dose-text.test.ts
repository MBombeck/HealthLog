/**
 * `dose` is the person's text. The forms write "{amount} {unit}" with a unit
 * from a list that grows, so an older client meets units it does not know. The
 * server keeps such a text as it stands: an edit that does not name `dose`
 * leaves it alone, and one that sends a unit outside the list stores it.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { POST as createMedication } from "@/app/api/medications/route";
import {
  GET as readMedication,
  PUT as updateMedication,
} from "@/app/api/medications/[id]/route";

import { callRoute, type RouteAuth } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
let owner: RouteAuth;

beforeEach(async () => {
  await truncateAllTables(prisma);
  owner = await makeSession(await makeUser({ timezone: "UTC" }));
});

type Wire = { id: string; name: string; dose: string; unitsPerDose: number };

const create = (body: Record<string, unknown>) =>
  callRoute<Wire>(createMedication, {
    method: "POST",
    route: "/api/medications",
    body: {
      name: "Macrogol",
      schedules: [{ windowStart: "08:00", windowEnd: "09:00" }],
      ...body,
    },
    auth: owner,
  });

const put = (id: string, body: Record<string, unknown>) =>
  callRoute<Wire>(updateMedication, {
    method: "PUT",
    route: "/api/medications/{id}",
    params: { id },
    body,
    auth: owner,
  });

const read = (id: string) =>
  callRoute<Wire>(readMedication, {
    method: "GET",
    route: "/api/medications/{id}",
    params: { id },
    auth: owner,
  });

describe("the dose text", () => {
  it.each(["2 sachets", "4 pumps", "2 lozenges", "1 Messlöffel abends"])(
    "%s survives an edit that does not name it",
    async (dose) => {
      const { data } = await create({ dose, unitsPerDose: 2 });
      expect(data.dose).toBe(dose);

      expect((await put(data.id, { name: "Renamed" })).status).toBe(200);
      expect((await read(data.id)).data).toMatchObject({
        name: "Renamed",
        dose,
        unitsPerDose: 2,
      });
    },
  );

  it("is stored as sent, with a unit outside the list too", async () => {
    const { data } = await create({ dose: "2 sachets", unitsPerDose: 2 });
    await put(data.id, { dose: "3 lozenges" });
    // The supply count is a field of its own; the text does not move it.
    expect((await read(data.id)).data).toMatchObject({
      dose: "3 lozenges",
      unitsPerDose: 2,
    });
  });
});
