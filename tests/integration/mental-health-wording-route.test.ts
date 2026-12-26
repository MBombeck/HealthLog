/**
 * `GET /api/mental-health/wording`: the questionnaire text as the apps read
 * it, through the real route and checked against the published contract by
 * the kit.
 *
 * The text is compared with the wording registry for every app language, so
 * a word lost or changed on the way out fails here. Access is the screener
 * history's own: a session on the record, and the record's module switched on.
 */
import { beforeEach, describe, expect, it } from "vitest";

import { GET as listAssessments } from "@/app/api/mental-health/assessments/route";
import { GET as readWording } from "@/app/api/mental-health/wording/route";
import { locales, type Locale } from "@/lib/i18n/config";
import { INSTRUMENT_ORDER, INSTRUMENTS } from "@/lib/mental-health/instruments";
import { WORDING } from "@/lib/mental-health/wording";
import type { LocaleWording } from "@/lib/mental-health/wording/types";

import { anonymous, callRoute } from "../kit/call-route";
import { makeSession, makeUser, type SessionFixture } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

interface WordingFile {
  language: Locale;
  instruments: LocaleWording;
}

const ROUTE = "/api/mental-health/wording";

async function sessionWith(mentalHealth: boolean): Promise<SessionFixture> {
  const user = await makeUser({ modulePreferencesJson: { mentalHealth } });
  return makeSession(user);
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
});

describe("GET /api/mental-health/wording", () => {
  it("answers every app language with the registry's text, unchanged", async () => {
    const auth = await sessionWith(true);
    for (const locale of locales) {
      const result = await callRoute<WordingFile>(readWording, {
        method: "GET",
        route: ROUTE,
        query: { locale },
        auth,
      });
      expect(result.status, locale).toBe(200);
      const registry = Object.fromEntries(
        INSTRUMENT_ORDER.map((id) => [
          id,
          { ...WORDING[id][locale], attribution: INSTRUMENTS[id].attribution },
        ]),
      );
      expect(result.data, locale).toEqual({
        language: locale === "zh-CN" ? "en" : locale,
        // Through JSON, where the answer keys become strings.
        instruments: JSON.parse(JSON.stringify(registry)),
      });
    }
  });

  it("says of every text whether it is validated, and names the source of one that is", async () => {
    const { data } = await callRoute<WordingFile>(readWording, {
      method: "GET",
      route: ROUTE,
      query: { locale: "de" },
      auth: await sessionWith(true),
    });
    expect(data.instruments.PHQ9).toMatchObject({
      validated: true,
      source: expect.stringContaining("Pfizer"),
    });
    expect(data.instruments.SCI.validated).toBe(false);
    expect(data.instruments.SCI).not.toHaveProperty("source");
    // HealthLog's own translation still carries the licence's attribution.
    expect(data.instruments.SCI).toHaveProperty(
      "attribution",
      INSTRUMENTS.SCI.attribution,
    );
  });

  it.each([
    ["no locale", undefined],
    ["a language the app does not ship", "ja"],
    ["an empty locale", ""],
  ])("refuses %s with 422", async (_name, locale) => {
    const result = await callRoute(readWording, {
      method: "GET",
      route: ROUTE,
      ...(locale === undefined ? {} : { query: { locale } }),
      auth: await sessionWith(true),
    });
    expect(result.status).toBe(422);
  });

  it("refuses without a session and with the module off, as the history does", async () => {
    const off = await sessionWith(false);
    for (const [auth, status] of [
      [anonymous, 401],
      [off, 403],
    ] as const) {
      const wording = await callRoute(readWording, {
        method: "GET",
        route: ROUTE,
        query: { locale: "de" },
        auth,
      });
      const history = await callRoute(listAssessments, {
        method: "GET",
        route: "/api/mental-health/assessments",
        auth,
      });
      expect(wording.status).toBe(status);
      expect(history.status).toBe(status);
      expect(wording.body).toMatchObject({
        meta: {
          errorCode: (history.body as { meta: { errorCode: string } }).meta
            .errorCode,
        },
      });
    }
  });
});
