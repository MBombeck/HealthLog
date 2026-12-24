/**
 * A renamed marker is found and shown by its new name everywhere its readings
 * appear. The rename writes the marker only; the reading keeps the name its
 * report printed, which still finds it.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET as DAY } from "@/app/api/day/[date]/route";
import { GET as LABS } from "@/app/api/labs/route";
import { POST as SEARCH } from "@/app/api/search/route";
import type { SearchResponse } from "@/lib/search/contract";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser, type SessionFixture } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const prisma = getPrismaClient();
const PRINTED = "Ferritin i.S.";
const NAME = "Iron store";

let auth: SessionFixture;
let biomarkerId: string;

beforeEach(async () => {
  await truncateAllTables(prisma);
  const user = await makeUser({ timezone: "UTC" });
  auth = await makeSession(user);
  const biomarker = await prisma.biomarker.create({
    data: {
      userId: user.id,
      name: NAME,
      unit: "ng/mL",
      aliases: {
        create: {
          userId: user.id,
          name: "Speichereisen",
          nameFolded: "speichereisen",
          source: "MANUAL",
        },
      },
    },
  });
  biomarkerId = biomarker.id;
  await prisma.labResult.create({
    data: {
      userId: user.id,
      biomarkerId,
      analyte: PRINTED,
      value: 45,
      unit: "ng/mL",
      takenAt: new Date("2026-10-05T12:00:00.000Z"),
    },
  });
});

async function labHits(q: string) {
  const res = await callRoute<SearchResponse>(SEARCH, {
    method: "POST",
    route: "/api/search",
    body: { q },
    auth,
  });
  expect(res.status).toBe(200);
  return (res.data?.groups ?? [])
    .filter((group) => group.kind === "lab")
    .flatMap((group) => group.hits.map((hit) => [hit.title?.text, hit.path]));
}

describe("a renamed lab marker", () => {
  it("is found by its name, an alias and the printed name, once each", async () => {
    for (const q of ["Iron store", "Speichereisen", "Ferritin"]) {
      expect(await labHits(q), q).toEqual([[NAME, `/labs/${biomarkerId}`]]);
    }
  });

  it("answers the labs list by its name", async () => {
    for (const query of [
      { analyte: NAME },
      { q: "iron" },
      { q: "speicher" },
      { q: "ferr" },
    ]) {
      const res = await callRoute<{ results: Array<{ analyte: string }> }>(
        LABS,
        { method: "GET", route: "/api/labs", query, auth },
      );
      expect(
        res.data?.results.map((row) => row.analyte),
        JSON.stringify(query),
      ).toEqual([NAME]);
    }
  });

  it("names the reading on its day", async () => {
    const res = await callRoute<{
      events: Array<{ kind: string; title: string }>;
    }>(DAY, {
      method: "GET",
      route: "/api/day/{date}",
      params: { date: "2026-10-05" },
      auth,
    });
    expect(
      res.data?.events.filter((e) => e.kind === "labResult"),
    ).toMatchObject([{ title: NAME }]);
  });
});
