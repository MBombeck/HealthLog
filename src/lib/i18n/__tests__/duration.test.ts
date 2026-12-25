import { describe, expect, it } from "vitest";

import { getServerTranslator } from "@/lib/i18n/server-translator";
import { formatDurationMinutes, splitHoursMinutes } from "../duration";

describe("splitHoursMinutes", () => {
  it("rounds the total before splitting, so a minute never reads 60", () => {
    expect(splitHoursMinutes(479.6)).toEqual({ hours: 8, minutes: 0 });
    expect(splitHoursMinutes(59.5)).toEqual({ hours: 1, minutes: 0 });
    expect(splitHoursMinutes(464.4)).toEqual({ hours: 7, minutes: 44 });
    expect(splitHoursMinutes(12)).toEqual({ hours: 0, minutes: 12 });
  });

  it("is the split the duration label prints", () => {
    const { t } = getServerTranslator("en");
    expect(formatDurationMinutes(479.6, t)).toBe(
      t("common.durationHoursMinutes", { hours: 8, minutes: 0 }),
    );
  });
});
