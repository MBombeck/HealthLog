import { describe, expect, it } from "vitest";

import { presenceAnswersIn } from "../use-insights-presence";

/**
 * `GET /api/insights/presence` declares `requireRecordAuth("manage", "record")`.
 * A grant below that is refused with `sharing.access.denied`, and the shell
 * leaves the record on that code, so a surface a narrower grant can open must
 * not ask. These are the grants the dashboard can be opened under.
 */
describe("presenceAnswersIn", () => {
  it("answers in one's own record", () => {
    expect(presenceAnswersIn(null)).toBe(true);
    expect(presenceAnswersIn(undefined)).toBe(true);
  });

  it("answers under MANAGE over the whole record", () => {
    expect(presenceAnswersIn({ level: "manage", sections: null })).toBe(true);
  });

  it("does not answer under READ or WRITE, even over the whole record", () => {
    expect(presenceAnswersIn({ level: "read", sections: null })).toBe(false);
    expect(presenceAnswersIn({ level: "write", sections: null })).toBe(false);
  });

  it("does not answer under a grant narrowed to sections", () => {
    expect(
      presenceAnswersIn({ level: "manage", sections: ["measurements"] }),
    ).toBe(false);
    expect(presenceAnswersIn({ level: "manage", sections: [] })).toBe(false);
  });
});
