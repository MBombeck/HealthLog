/**
 * Migration 0696: the start page's sleep-rating question is on for accounts
 * with a saved layout too. A stored list of enabled ask categories that lacks
 * `sleep_rating` gains it; an empty list (every category off), a list that
 * already names it, no stored list and a stored value of another shape stay
 * as they are.
 *
 * The container applies every migration before any row exists, so the test
 * seeds the layouts and runs the shipped file again, read from disk rather
 * than copied. A second run proves it idempotent, and the layout reader shows
 * the question on where the list was extended.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";

import { resolveDashboardLayout } from "@/lib/dashboard-layout";

import { getPrismaClient, truncateAllTables } from "./setup";

const MIGRATION = join(
  process.cwd(),
  "prisma/migrations/0696_ask_sleep_rating_on/migration.sql",
);

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

async function seed(id: string, layout: unknown) {
  await getPrismaClient().user.create({
    data: {
      id,
      username: id,
      email: `${id}@example.test`,
      ...(layout === null ? {} : { dashboardWidgetsJson: layout as never }),
    },
  });
}

async function stored(id: string): Promise<unknown> {
  const user = await getPrismaClient().user.findUniqueOrThrow({
    where: { id },
    select: { dashboardWidgetsJson: true },
  });
  return user.dashboardWidgetsJson;
}

async function run() {
  await getPrismaClient().$executeRawUnsafe(readFileSync(MIGRATION, "utf8"));
}

describe("0696: the sleep-rating question reaches stored layouts", () => {
  it("appends sleep_rating to a stored list without it and leaves the rest alone", async () => {
    await seed("partial", {
      version: 1,
      widgets: [],
      enabledHeroItemKinds: ["preventive_care", "feature_offer"],
    });
    await seed("all-off", {
      version: 1,
      widgets: [],
      enabledHeroItemKinds: [],
    });
    await seed("named", {
      version: 1,
      widgets: [],
      enabledHeroItemKinds: ["sleep_rating", "preventive_care"],
    });
    await seed("no-list", { version: 1, widgets: [] });
    await seed("not-a-list", {
      version: 1,
      widgets: [],
      enabledHeroItemKinds: "preventive_care",
    });
    await seed("not-an-object", ["preventive_care"]);
    await seed("never-saved", null);

    await run();

    const partial = (await stored("partial")) as {
      enabledHeroItemKinds: string[];
    };
    expect(partial.enabledHeroItemKinds).toEqual([
      "preventive_care",
      "feature_offer",
      "sleep_rating",
    ]);
    expect(resolveDashboardLayout(partial).enabledHeroItemKinds).toContain(
      "sleep_rating",
    );

    // Every category switched off is an explicit choice, the question too.
    const allOff = await stored("all-off");
    expect(allOff).toEqual({
      version: 1,
      widgets: [],
      enabledHeroItemKinds: [],
    });
    expect(resolveDashboardLayout(allOff).enabledHeroItemKinds).toEqual([]);

    expect(await stored("named")).toEqual({
      version: 1,
      widgets: [],
      enabledHeroItemKinds: ["sleep_rating", "preventive_care"],
    });
    expect(await stored("no-list")).toEqual({ version: 1, widgets: [] });
    expect(await stored("not-a-list")).toEqual({
      version: 1,
      widgets: [],
      enabledHeroItemKinds: "preventive_care",
    });
    expect(await stored("not-an-object")).toEqual(["preventive_care"]);
    expect(await stored("never-saved")).toBeNull();

    // Idempotent: a second run appends nothing twice and touches nothing else.
    const before = await Promise.all(
      [
        "partial",
        "all-off",
        "named",
        "no-list",
        "not-a-list",
        "not-an-object",
        "never-saved",
      ].map(stored),
    );
    await run();
    const after = await Promise.all(
      [
        "partial",
        "all-off",
        "named",
        "no-list",
        "not-a-list",
        "not-an-object",
        "never-saved",
      ].map(stored),
    );
    expect(after).toEqual(before);
  });
});
