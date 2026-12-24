/**
 * Every toast that offers an Undo takes it from `undoAction`, which keeps the
 * toast up long enough to use it.
 */
import { describe, expect, it } from "vitest";

import { readSourceFolder, requireFloor } from "./helpers/source-files";

describe("undo toasts", () => {
  it("all come from undoAction", () => {
    const files = readSourceFolder("src", {
      floor: 3000,
      include: (rel) =>
        !rel.includes("__tests__") && !rel.startsWith("generated/"),
    });
    requireFloor(
      "files with an undo toast",
      files.filter(([, text]) => text.includes("undoAction(t,")),
      14,
    );
    expect(
      files
        .filter(
          ([rel, text]) =>
            rel !== "lib/undo-toast.ts" &&
            text.includes('label: t("common.undo")'),
        )
        .map(([rel]) => rel),
    ).toEqual([]);
  });
});
