/** Which reminders count as a person's check-ups (`checkups-where.ts`). */
import { beforeEach, describe, expect, it, vi } from "vitest";

const modules = vi.hoisted(() => ({ map: {} as Record<string, boolean> }));
vi.mock("@/lib/modules/gate", () => ({
  resolveModuleMap: async () => modules.map,
}));

import { checkupsWhere } from "../checkups-where";

beforeEach(() => {
  modules.map = {};
});

describe("checkupsWhere", () => {
  it("leaves out appointments and nothing else while every module is on", async () => {
    expect(await checkupsWhere("u1")).toEqual({
      userId: "u1",
      deletedAt: null,
      origin: { not: "ENCOUNTER" },
    });
  });

  it("leaves out the measurements of a switched-off module, and keeps a reminder without a type", async () => {
    modules.map = { sleep: false, glucose: false, vaccinations: false };
    const where = await checkupsWhere("u1");
    const [{ OR }] = where.AND as Array<{
      OR: [{ measurementType: null }, { measurementType: { notIn: string[] } }];
    }>;
    expect(OR[0]).toEqual({ measurementType: null });
    const hidden = OR[1].measurementType.notIn;
    expect(hidden).toContain("SLEEP_DURATION");
    expect(hidden).toContain("BLOOD_GLUCOSE");
    expect(hidden).not.toContain("BLOOD_PRESSURE_SYS");
    expect(hidden).not.toContain("WEIGHT");
    // A confirmed booster does not follow the vaccinations module.
    expect(JSON.stringify(where)).not.toContain("vaccination");
  });
});
