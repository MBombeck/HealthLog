/**
 * Storing that the SSO second-factor question was asked runs after the
 * sign-in has succeeded and its cookie is set. A failed write there must not
 * turn that sign-in into a 500: the question is simply asked again next time.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  prisma: { user: { updateMany: vi.fn() } },
}));
vi.mock("@/lib/db", () => db);
const logging = vi.hoisted(() => ({ annotate: vi.fn() }));
vi.mock("@/lib/logging/context", () => logging);

import { markSsoFactorChoiceAsked } from "../sso-second-factor";

beforeEach(() => {
  vi.clearAllMocks();
});

describe("markSsoFactorChoiceAsked", () => {
  it("stores APP only while the account has no answer", async () => {
    db.prisma.user.updateMany.mockResolvedValue({ count: 1 });
    await markSsoFactorChoiceAsked("user_1");
    expect(db.prisma.user.updateMany).toHaveBeenCalledWith({
      where: { id: "user_1", ssoSecondFactor: null },
      data: { ssoSecondFactor: "APP" },
    });
  });

  it("does not throw when the write fails, and notes it", async () => {
    db.prisma.user.updateMany.mockRejectedValue(new Error("db down"));
    await expect(markSsoFactorChoiceAsked("user_1")).resolves.toBeUndefined();
    expect(logging.annotate).toHaveBeenCalledWith({
      meta: { sso_factor_choice_mark_failed: true },
    });
  });
});
