/**
 * What the two repairs of unstamped Health Connect rows call "written".
 *
 * Both re-sport a row only while it still holds what the old table wrote for
 * its code. That is history: read from today's table instead, every code
 * whose bucket has moved since would look edited, stay on its old sport and
 * leave the run reporting done. The values each statement binds are read here
 * and held against the frozen table.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/db", () => ({ prisma: {} }));

import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { repairHealthConnectExerciseTypes } from "@/lib/jobs/health-connect-exercise-type-repair";

import { settleResentExerciseTypes } from "../exercise-type-resend";
import {
  decisiveHealthConnectCodes,
  legacyWrittenHealthConnectSport,
  mapHealthConnectSportType,
} from "../exercise-types";

describe("the sport an unstamped Health Connect row was written with", () => {
  it("is the frozen table's in the boot repair, for every decided code", async () => {
    const $queryRaw = vi.fn(async (..._args: unknown[]) => []);
    await repairHealthConnectExerciseTypes({
      $queryRaw,
    } as unknown as PrismaClient);

    // The rules are the first value of the statement: code, numbering,
    // written, sport, per decided code.
    const rules = ($queryRaw.mock.calls[0]![1] as Prisma.Sql).values;
    const codes = decisiveHealthConnectCodes();
    expect(rules).toHaveLength(codes.length * 4);
    const moved: number[] = [];
    codes.forEach((code, i) => {
      expect(rules[i * 4]).toBe(code);
      const written = rules[i * 4 + 2];
      expect(written, String(code)).toBe(legacyWrittenHealthConnectSport(code));
      if (written !== mapHealthConnectSportType(code, "platform")) {
        moved.push(code);
      }
    });
    // Snowshoeing (40) and squash (43) sit elsewhere in today's table, so
    // reading that one would fail above.
    expect(moved).toEqual([40, 43]);
  });

  it("is the frozen table's when a session is sent again", async () => {
    const $queryRaw = vi.fn(async (_sql: Prisma.Sql) => []);
    // Jetpack 25 is an elliptical; platform 25 is paddling, rowing today.
    const codes = [25, 50, 54, 56];
    await settleResentExerciseTypes(
      { $queryRaw } as unknown as PrismaClient,
      "u1",
      codes.map((exerciseType, i) => ({
        externalId: `hc:00000000-0000-0000-0000-00000000000${i}`,
        exerciseType,
      })),
      "androidx",
    );
    const { values } = $queryRaw.mock.calls[0]![0];
    expect(values[1]).toEqual(codes);
    expect(values[2]).toEqual(codes.map(legacyWrittenHealthConnectSport));
    expect(values[2]).not.toEqual(
      codes.map((c) => mapHealthConnectSportType(c, "platform")),
    );
  });
});
