import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { makeFormatters } from "@/lib/format-locale";
import {
  CONNECTION_HEALTH_REASONS,
  CONNECTION_HEALTH_STATES,
} from "@/lib/integrations/connection-health";

import de from "../../../../../messages/de.json";
import ru from "../../../../../messages/ru.json";
import en from "../../../../../messages/en.json";
import es from "../../../../../messages/es.json";
import fr from "../../../../../messages/fr.json";
import itMessages from "../../../../../messages/it.json";
import ko from "../../../../../messages/ko.json";
import nl from "../../../../../messages/nl.json";
import pl from "../../../../../messages/pl.json";
import ptBR from "../../../../../messages/pt-BR.json";
import tr from "../../../../../messages/tr.json";
import zhCN from "../../../../../messages/zh-CN.json";

import {
  diagnosticsText,
  healthStatusTone,
  healthSentence,
  namedItemList,
} from "../integration-health-copy";
import { formatInstant } from "@/lib/i18n/relative-time";
import { healthFixture } from "./health-fixture";

const CATALOGS: Record<Locale, unknown> = {
  de,
  en,
  es,
  tr,
  "zh-CN": zhCN,
  fr,
  it: itMessages,
  pl,
  nl,
  ko,
  "pt-BR": ptBR,
  ru: ru,
};

function translator(locale: Locale) {
  return (key: string, params?: Record<string, string | number>) => {
    const value = key
      .split(".")
      .reduce<unknown>(
        (node, part) => (node as Record<string, unknown> | undefined)?.[part],
        CATALOGS[locale],
      );
    if (typeof value !== "string") return key;
    return value.replace(/\{(\w+)\}/g, (_, name: string) =>
      String(params?.[name] ?? `{${name}}`),
    );
  };
}

const NOW = new Date("2026-10-15T12:00:00.000Z");
const fmt = makeFormatters("de", "Europe/Berlin", "AUTO", "AUTO");

// The short date leaves the year out only inside the reader's current year,
// and that year comes from the wall clock, not from the `now` each call is
// handed. Pin the wall clock to the same instant, or every expectation below
// gains a year the day the calendar leaves 2026.
beforeAll(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
});
afterAll(() => {
  vi.useRealTimers();
});
const t = translator("de");

describe("formatInstant", () => {
  it("reads today and yesterday with the time, older instants with the date", () => {
    expect(formatInstant("2026-10-15T05:12:00.000Z", t, fmt, NOW)).toBe(
      "heute, 07:12",
    );
    expect(formatInstant("2026-10-14T16:40:00.000Z", t, fmt, NOW)).toBe(
      "gestern, 18:40",
    );
    expect(formatInstant("2026-10-12T12:00:00.000Z", t, fmt, NOW)).toBe(
      "12.10., 14:00",
    );
  });

  it("reads yesterday across a change of clocks", () => {
    // Monday 2026-03-30 00:30 CEST, after the 23-hour Sunday: 24 hours back
    // is Saturday.
    const afterSpring = new Date("2026-03-29T22:30:00.000Z");
    expect(formatInstant("2026-03-29T18:00:00.000Z", t, fmt, afterSpring)).toBe(
      "gestern, 20:00",
    );
    expect(formatInstant("2026-03-28T18:00:00.000Z", t, fmt, afterSpring)).toBe(
      "28.03., 19:00",
    );
    // Sunday 2026-10-25 23:30 CET, late in the 25-hour day: 24 hours back is
    // still the 25th.
    const lateFallBack = new Date("2026-10-25T22:30:00.000Z");
    expect(
      formatInstant("2026-10-24T18:00:00.000Z", t, fmt, lateFallBack),
    ).toBe("gestern, 20:00");
  });

  it("buckets the day in the reader's zone, not UTC", () => {
    // 23:30 UTC on the 14th is already the 15th in Berlin.
    expect(formatInstant("2026-10-14T23:30:00.000Z", t, fmt, NOW)).toBe(
      "heute, 01:30",
    );
  });
});

describe("namedItemList", () => {
  it("names up to three types", () => {
    expect(
      namedItemList(
        [
          { item: "spo2", cause: "plan" },
          { item: "vascularAge", cause: "plan" },
          { item: "ecg", cause: "plan" },
        ],
        t,
        "de",
      ),
    ).toBe("SpO₂, Gefäßalter und EKG und Vorhofflimmern");
  });

  it("names two and counts the rest beyond three", () => {
    expect(
      namedItemList(
        ["spo2", "vascularAge", "ecg", "vo2Max", "weight"].map((item) => ({
          item,
          cause: "plan" as const,
        })),
        t,
        "de",
      ),
    ).toBe("SpO₂, Gefäßalter und 3 weitere Werte");
  });

  it("names the Withings activity scope gap", () => {
    expect(
      namedItemList(
        [
          { item: "activity", cause: "permission" },
          { item: "sleep", cause: "permission" },
        ],
        t,
        "de",
      ),
    ).toBe("Aktivität und Schlaf");
  });
});

describe("healthSentence", () => {
  const opts = { provider: "Oura", locale: "de" as const, fmt, now: NOW };

  it("uses the dated sentence when the server dates the condition", () => {
    expect(
      healthSentence(
        healthFixture({
          state: "degraded",
          reason: "no_new_data",
          since: "2026-10-14T16:40:00.000Z",
        }),
        t,
        opts,
      ),
    ).toBe("Seit gestern, 18:40 sind keine neuen Daten gekommen.");
  });

  it("falls back to an undated sentence rather than printing nothing", () => {
    expect(
      healthSentence(
        healthFixture({ state: "degraded", reason: "provider_errors" }),
        t,
        opts,
      ),
    ).toBe(
      "Oura antwortet gerade nicht zuverlässig. HealthLog versucht es weiter, du musst nichts tun.",
    );
  });

  it("tells an Apple Health user to open the app", () => {
    expect(
      healthSentence(
        healthFixture({
          state: "degraded",
          reason: "no_new_data",
          since: "2026-10-12T12:00:00.000Z",
        }),
        t,
        { ...opts, provider: "Apple Health", appleHealth: true },
      ),
    ).toBe(
      "Seit 12.10., 14:00 sind keine neuen Daten gekommen. Öffne HealthLog einmal auf dem iPhone.",
    );
  });

  it.each(locales)(
    "has a sentence and a status tone for every state and reason in %s",
    (locale) => {
      const tl = translator(locale);
      const f = makeFormatters(locale, "Europe/Berlin", "AUTO", "AUTO");
      for (const state of CONNECTION_HEALTH_STATES) {
        expect(["active", "error"]).toContain(healthStatusTone(state));
      }
      for (const reason of CONNECTION_HEALTH_REASONS) {
        for (const since of [null, "2026-10-14T16:40:00.000Z"]) {
          const sentence = healthSentence(
            healthFixture({
              reason,
              since,
              unavailable: [
                { item: "spo2", cause: "plan" },
                { item: "activity", cause: "permission" },
              ],
            }),
            tl,
            { provider: "Oura", locale, fmt: f, now: NOW },
          );
          expect(sentence, `${locale} ${reason}`).not.toMatch(
            /settings\.|\{\w+\}| · | — | – /,
          );
          expect(sentence.length).toBeGreaterThan(5);
        }
      }
    },
  );
});

describe("diagnosticsText", () => {
  it("prints the draft's block from health alone", () => {
    const text = diagnosticsText(
      {
        version: "1.42.4",
        provider: "Oura",
        health: healthFixture({
          state: "degraded",
          reason: "provider_errors",
          since: "2026-10-14T18:40:00.000Z",
          lastSuccessAt: "2026-10-14T18:12:00.000Z",
          lastDataAt: "2026-10-14T07:55:00.000Z",
          unavailable: [{ item: "spo2", cause: "permission" }],
          diagnostics: {
            ledgerState: "error_transient",
            failingLegs: ["sleep"],
            failingSince: "2026-10-14T18:40:00.000Z",
            lastAttemptAt: "2026-10-15T09:15:00.000Z",
            verdict: "failing",
            recentCalls: [
              {
                endpoint: "sleep",
                status: "transient",
                at: "2026-10-15T09:15:00.000Z",
                errorCode: "503",
              },
              {
                endpoint: "readiness",
                status: "ok",
                at: "2026-10-15T08:15:00.000Z",
                errorCode: null,
              },
            ],
          },
        }),
      },
      t,
    );
    expect(text.split("\n")).toEqual([
      "HealthLog 1.42.4  Oura",
      "Zustand: degraded / provider_errors seit 2026-10-14 18:40 UTC",
      "Letzte Synchronisierung: 2026-10-14 18:12 UTC",
      "Letzte Daten: 2026-10-14 07:55 UTC",
      "Ledger: error_transient, fehlende Teile: sleep",
      "Letzte Aufrufe:",
      "  2026-10-15 09:15  sleep      transient        503",
      "  2026-10-15 08:15  readiness  ok",
      "Nicht verfügbar: spo2 (Freigabe)",
    ]);
  });

  it("leaves out what the server does not know instead of inventing it", () => {
    const text = diagnosticsText(
      {
        version: "",
        provider: "Apple Health",
        health: healthFixture({
          lastSuccessAt: null,
          lastDataAt: null,
          diagnostics: {
            ledgerState: null,
            failingLegs: [],
            failingSince: null,
            lastAttemptAt: null,
            verdict: "fresh",
            recentCalls: [],
          },
        }),
      },
      t,
    );
    expect(text.split("\n")).toEqual([
      "HealthLog  Apple Health",
      "Zustand: ok / data_arriving",
      "Letzte Synchronisierung: keine",
      "Letzte Daten: keine",
    ]);
  });
});
