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
 */
import { describe, expect, it } from "vitest";

import { locales, type Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import {
  CONVERSATIONAL_CONTRACTS,
  screenModelOutput,
  type ScreenOptions,
} from "../outbound-screen";
import corpus from "./reply-language.json";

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
