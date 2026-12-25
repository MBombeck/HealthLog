import { describe, expect, it } from "vitest";

import { nutrientDaySources } from "../day-sources";

const t = ((key: string) => key.split(".").pop()!) as Parameters<
  typeof nutrientDaySources
>[1];

describe("nutrientDaySources", () => {
  it("never leaves the relay alone when the app behind it is known", () => {
    const line = nutrientDaySources(
      { bySource: { HEALTH_CONNECT: 2100 }, sourceApp: "MacroFactor" },
      t,
    );
    expect(line.split(", ")).toHaveLength(2);
    expect(line.endsWith(", MacroFactor")).toBe(true);
  });

  it("does not say Health Connect twice for its own app", () => {
    expect(
      nutrientDaySources(
        { bySource: { HEALTH_CONNECT: 2100 }, sourceApp: "Health Connect" },
        ((key: string) =>
          /healthconnect$/i.test(key) ? "Health Connect" : key) as typeof t,
      ),
    ).toBe("Health Connect");
  });

  it("names the app beside its relay, not beside another source", () => {
    const line = nutrientDaySources(
      { bySource: { HEALTH_CONNECT: 500, MANUAL: 250 }, sourceApp: "Yazio" },
      t,
    );
    expect(line.split(", ")[1]).toBe("Yazio");
    expect(line.split(", ")).toHaveLength(3);
    expect(
      nutrientDaySources({ bySource: { MANUAL: 250 }, sourceApp: null }, t),
    ).not.toContain(",");
  });
});
