/**
 * Settings > Arrangement names every place whose order or view the server
 * stores. Workouts and vaccinations each kept a stored choice for releases
 * that only their own page's wrench reached, so nobody who looked under
 * Arrangement found them.
 *
 * Two ends are read and compared: the display columns on `User` and the
 * lists inside `moduleListLayoutJson` on one side, the rows of the hub on the
 * other. A new column or list fails here until it has a row, or a reason.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { LAYOUT_GROUPS } from "@/components/settings/layout-groups";
import { MODULE_LIST_KEYS } from "@/lib/settings/module-list-layout";

/** The hub row each stored choice is set under. */
const ROW_FOR: Record<string, string> = {
  dashboardWidgetsJson: "dashboard",
  insightsLayoutJson: "insights",
  medicationListLayoutJson: "medications",
  documentsLayoutJson: "documents",
  moodTagLayoutJson: "mood",
  "moduleListLayoutJson.labs": "labs",
  "moduleListLayoutJson.illness": "illness",
  "moduleListLayoutJson.vorsorge": "checkups",
  "moduleListLayoutJson.workouts": "workouts",
  "moduleListLayoutJson.vaccinations": "vaccinations",
};

function storedChoices(): string[] {
  const schema = readFileSync(
    join(process.cwd(), "prisma/schema.prisma"),
    "utf8",
  );
  const user = /^model User \{\n([\s\S]*?)^\}/m.exec(schema)?.[1] ?? "";
  const columns = [
    ...user.matchAll(/^\s+(\w*(?:Layout|Widgets)Json)\s+Json/gm),
  ].map((match) => match[1]);
  return columns.flatMap((column) =>
    column === "moduleListLayoutJson"
      ? MODULE_LIST_KEYS.map((list) => `${column}.${list}`)
      : [column],
  );
}

describe("every stored order or view has a row under Arrangement", () => {
  it("covers the stored choices exactly", () => {
    const stored = storedChoices();
    expect(stored.length).toBeGreaterThan(MODULE_LIST_KEYS.length);
    expect(stored.sort()).toEqual(Object.keys(ROW_FOR).sort());
  });

  it("maps each onto a row of the hub, and no row stands for nothing", () => {
    expect(Object.values(ROW_FOR).sort()).toEqual(
      LAYOUT_GROUPS.map((group) => group.id).sort(),
    );
  });
});
