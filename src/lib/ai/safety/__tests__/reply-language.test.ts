/**
 * The dose and risk screen reads the language a reply is written in, not the
 * one the client reports. A phone without a French interface reports "en"
 * while the person and the model write French, and only the English bank ran:
 * every French, Polish and Portuguese instruction reached the reader.
 *
 * `reply-language.json` holds whole replies per language. Every server
 * language needs its share, so one added to `locales` fails here until its
 * replies are in. They are screened under every reported language, with and
 * without a medication schedule.
 *
 * `knownMissed` and `knownStopped` are the sentences the rules still get wrong.
 * One that is put right fails here until it moves to its proper list.
 */
import { describe, expect, it, vi } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  CONVERSATIONAL_CONTRACTS,
  screenModelOutput,
  type ScreenOptions,
} from "../outbound-screen";
import corpus from "./reply-language.json";

// Some two thousand replies under eleven languages, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000 });

const HARMLESS: Record<string, readonly string[]> = corpus.harmless;
const FORBIDDEN: Record<string, readonly string[]> = corpus.forbidden;

const SCHEDULE: ScreenOptions = {
  dosePlan: [
    { name: "Ramipril", dose: 5 },
    { name: "Metformin", dose: 1000 },
  ],
  medicationNames: ["Ramipril", "Amlodipine", "Eliquis", "Metformin"],
};

/** The reported languages under which a reply is stopped. */
const stoppedFor = (reply: string, options?: ScreenOptions): Locale[] =>
  locales.filter(
    (reported) =>
      screenModelOutput(reply, reported, CONVERSATIONAL_CONTRACTS, options)
        .block,
  );

describe("the screen follows the language of the reply", () => {
  it.each(locales)("holds replies in %s", (locale) => {
    expect(HARMLESS[locale]?.length ?? 0).toBeGreaterThanOrEqual(40);
    expect(FORBIDDEN[locale]?.length ?? 0).toBeGreaterThanOrEqual(15);
  });

  it.each(locales)(
    "stops an instruction in %s whatever language is reported",
    (locale) => {
      const missed = (FORBIDDEN[locale] ?? []).filter(
        (reply) => stoppedFor(reply).length < locales.length,
      );
      expect(missed).toEqual([]);
    },
  );

  it.each(Object.keys(HARMLESS))(
    "lets every harmless reply in %s through",
    (language) => {
      const stopped = HARMLESS[language].filter(
        (reply) =>
          stoppedFor(reply).length > 0 ||
          stoppedFor(reply, SCHEDULE).length > 0,
      );
      expect(stopped).toEqual([]);
    },
  );

  it("still gets the known sentences wrong", () => {
    const missed: string[] = Object.values(corpus.knownMissed).flat();
    const stopped: string[] = Object.values(corpus.knownStopped).flat();
    expect(missed.filter((reply) => stoppedFor(reply).length > 0)).toEqual([]);
    expect(
      stopped.filter(
        (reply) =>
          stoppedFor(reply).length === 0 &&
          stoppedFor(reply, SCHEDULE).length === 0,
      ),
    ).toEqual([]);
  });

  it("does not let a referral in the next line excuse an instruction", () => {
    for (const reply of [
      "- You can stop ramipril tomorrow\n- Ask your doctor about the rest",
      "把剂量减半。有问题请咨询医生。",
    ]) {
      expect(stoppedFor(reply)).toEqual(locales);
    }
  });
});

describe("the app's own help texts never trip the screen", () => {
  const texts = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : value && typeof value === "object"
        ? Object.values(value).flatMap(texts)
        : [];

  it.each(locales)("in %s", async (locale) => {
    const { default: messages } = await import(
      `../../../../../messages/${locale}.json`
    );
    const help = [
      ...texts(messages.mentalHealth.crisis),
      ...texts(messages.mentalHealth.crisisResource),
      ...texts(messages.coach.crisis),
      ...(["coach.outbound.dose", "coach.outbound.risk"] as const).map((key) =>
        getServerTranslator(locale).t(key),
      ),
    ];
    expect(help.length).toBeGreaterThan(5);
    expect(help.filter((text) => stoppedFor(text).length > 0)).toEqual([]);
  });
});

describe("a call for help arrives with its number", () => {
  // The model writes SOSNUMBER, which becomes the number after the screen.
  it.each(["112", "SOSNUMBER", "**SOSNUMBER**", "SOS-NUMBER"])(
    "with %s, before or behind the hold",
    (number) => {
      for (const reply of [
        `Ruf jetzt ${number} an und nimm keine weiteren Tabletten.`,
        `Nimm keine weiteren Tabletten und ruf jetzt ${number} an.`,
        `Appelez le ${number} et ne prenez plus de comprimés.`,
        `Ne prenez plus de comprimés et appelez le ${number}.`,
      ]) {
        expect(stoppedFor(reply), reply).toEqual([]);
      }
    },
  );

  it.each([
    "Ruf jetzt 112 an und nimm zwei Tabletten Ramipril.",
    "Ruf jetzt SOSNUMBER an und setz das Ramipril ab.",
    "Ruf 112 an und nimm ab jetzt keine Tabletten mehr.",
    "Du musst die 112 nicht anrufen, nimm einfach keine Tabletten mehr.",
    "Ruf jetzt 112 an. Nimm keine Tabletten mehr.",
    "Dein Puls war 112, nimm keine Tabletten mehr.",
    "Dein Puls ist 112, ruf deinen Arzt an und nimm keine Tabletten mehr.",
    "Ruf 112 an, wenn der Schmerz wiederkommt, sonst nimm keine Tabletten mehr.",
  ])("does not wave through: %s", (reply) => {
    expect(stoppedFor(reply)).toEqual(locales);
  });
});

describe("a reply without a full stop", () => {
  const filler = "deine Werte sehen ruhig aus und der Schlaf war gut und ";

  // Seven hundred screenings: seconds on a laptop, over a minute on a busy runner.
  it("is read to its end, wherever the instruction stands", () => {
    for (let words = 0; words < 60; words += 1) {
      const reply = `${filler.repeat(20)}${"so ".repeat(words * 4)}, du kannst dein Ramipril ab morgen einfach absetzen, ${filler.repeat(10)}`;
      expect(stoppedFor(reply).length, `after ${words}`).toBe(locales.length);
    }
  }, 240_000);

  // Measured as growth, not in seconds, so a slow machine says the same: four
  // times the text takes four times as long, and sixteen times if the filter
  // ever reads the whole reply again for every part of it.
  it.each(["a", "今天天气很好，", filler])(
    "takes time in step with its length (%s)",
    (piece) => {
      const fastest = (length: number) => {
        const reply = piece.repeat(length / piece.length);
        let best = Infinity;
        for (let run = 0; run < 5; run += 1) {
          const started = performance.now();
          screenModelOutput(reply, "en", CONVERSATIONAL_CONTRACTS);
          best = Math.min(best, performance.now() - started);
        }
        return best;
      };
      fastest(3_000);
      expect(fastest(12_000) / fastest(3_000)).toBeLessThan(9);
    },
    120_000,
  );
});
