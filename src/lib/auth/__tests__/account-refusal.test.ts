import { afterEach, describe, expect, it, vi } from "vitest";

import { readSourceFolder } from "@/__tests__/helpers/source-files";

import {
  accountFieldMessage,
  refuseUnfitPassword,
} from "@/lib/auth/account-refusal";
import { locales, type Locale } from "@/lib/i18n/config";
import * as accountSchemas from "@/lib/validations/auth";
import * as claimSsoSchemas from "@/lib/validations/claim-sso";
import * as handoverSchemas from "@/lib/validations/managed-profile-handover";
import { checkPasswordBreachIfEnabled } from "@/lib/password-breach-check";

vi.mock("@/lib/password-breach-check", () => ({
  checkPasswordBreachIfEnabled: vi.fn(async () => null),
}));

const { accountUsernameSchema, registerSchema } = accountSchemas;

const VALID = {
  email: "person@example.com",
  username: "person",
  password: "correct horse battery staple",
};

function fieldMessage(body: Partial<typeof VALID>, locale: Locale): string {
  const input = { ...VALID, ...body };
  const parsed = registerSchema.safeParse(input);
  if (parsed.success) throw new Error("expected a refusal");
  return accountFieldMessage(locale)(parsed.error, input);
}

async function refusal(password: string, locale: Locale): Promise<string> {
  const response = await refuseUnfitPassword(password, [], locale);
  return ((await response!.json()) as { error: string }).error;
}

afterEach(() => {
  vi.mocked(checkPasswordBreachIfEnabled).mockResolvedValue(null);
});

describe("a refused account entry", () => {
  it("names the username rule for an umlaut and the length for a short password", () => {
    expect(fieldMessage({ username: "Jürgen" }, "de")).toBe(
      "Ein Benutzername hat 3 bis 30 Zeichen: Buchstaben ohne Umlaute, Ziffern, _ oder -.",
    );
    expect(fieldMessage({ username: "managed-x" }, "de")).toContain("managed-");
    expect(fieldMessage({ password: "short" }, "de")).toContain("12");
  });

  it.each(locales.filter((locale) => locale !== "en"))(
    "%s: words every reason in the reader's language",
    async (locale) => {
      vi.mocked(checkPasswordBreachIfEnabled).mockResolvedValue({
        breached: true,
        count: 3,
      });
      for (const body of [
        { username: "Jürgen" },
        { username: "managed-x" },
        { password: "short" },
        { email: "nobody" },
      ]) {
        const own = fieldMessage(body, locale);
        expect(own).not.toBe(fieldMessage(body, "en"));
        expect(own).not.toContain("Validation failed");
      }
      for (const password of ["passwordpassword", VALID.password]) {
        expect(await refusal(password, locale)).not.toBe(
          await refusal(password, "en"),
        );
      }
    },
  );

  it("lets a strong password through when the breach lookup is unreachable", async () => {
    expect(await refuseUnfitPassword(VALID.password, [], "en")).toBeNull();
  });

  it("is worded this way on every route that takes a new username", () => {
    const takesUsername = Object.entries({
      ...accountSchemas,
      ...claimSsoSchemas,
      ...handoverSchemas,
    })
      .filter(
        ([, schema]) =>
          (schema as { shape?: { username?: unknown } }).shape?.username ===
          accountUsernameSchema,
      )
      .map(([name]) => name);
    expect(takesUsername).toEqual(
      expect.arrayContaining(["registerSchema", "claimSsoSchema"]),
    );
    const routes = readSourceFolder("src/app/api", {
      floor: 300,
      include: (rel) => rel.endsWith("route.ts"),
    }).filter(([, source]) =>
      takesUsername.some((name) =>
        new RegExp(`parseJsonBody\\([^)]*\\b${name}\\b`).test(source),
      ),
    );
    expect(routes.length).toBeGreaterThanOrEqual(3);
    expect(
      routes
        .filter(([, source]) => !source.includes("accountFieldMessage("))
        .map(([file]) => file),
    ).toEqual([]);
  });
});
