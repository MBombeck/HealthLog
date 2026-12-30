import { describe, it, expect } from "vitest";
import { securityActivityWhere } from "../security-activity";

describe("securityActivityWhere", () => {
  it("scopes by userId and mirrors the predicate clauses", () => {
    const where = securityActivityWhere("user-1");
    expect(where.userId).toBe("user-1");
    expect(where.OR).toEqual([
      { action: { startsWith: "auth." } },
      { action: { contains: "export" } },
      { action: { in: ["user.account.delete", "user.data.clear"] } },
    ]);
  });
});
