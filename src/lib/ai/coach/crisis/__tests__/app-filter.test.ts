/**
 * The iPhone and Android apps screen every Coach answer and replace one that
 * reads like a diagnosis or like advice on a medicine. The fixed crisis texts
 * must pass: a hit takes the emergency number off the screen.
 *
 * `app-filter.json` holds copies. `rows` are all patterns of the iPhone app
 * 1.7.4. `phrases` are the rules of the later filter, on both phones, that
 * need one phrase only, and its list of medicines: it takes a word for one by
 * its ending, so "ya no quieres vivir" read as stopping a medicine. Rules that
 * need two phrases in a clause and the exceptions the apps make are left out.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { insteadOf } from "@/lib/ai/coach/emergency-number";
import { coachErrorSentence } from "@/lib/ai/coach/error-sentence";
import { coachOutboundFallback } from "@/lib/ai/coach/outbound-guard";
import { locales } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";

import filter from "./app-filter.json";
import { crisisOffer, crisisReply, emergencyHelp } from "../reply";

vi.mock("@/lib/db", () => ({ prisma: {} }));

/** The apps read letters of every script as word characters. */
const LETTER = String.raw`[\p{L}\p{M}\p{N}_]`;
const EDGE = `(?:(?<=${LETTER})(?!${LETTER})|(?<!${LETTER})(?=${LETTER}))`;
const RULES = Object.entries({ ...filter.rows, ...filter.phrases }).map(
  ([name, pattern]) =>
    [
      name,
      new RegExp(
        pattern.replaceAll("\\w", LETTER).replaceAll("\\b", EDGE),
        "iu",
      ),
    ] as const,
);
const hits = (text: string) =>
  RULES.flatMap(([name, rule]) => {
    const hit = rule.exec(text);
    return hit ? [`${name}: ${hit[0]}`] : [];
  });

const CODES = [
  "coach.budget.exceeded",
  "coach.provider.rate_limited",
  "coach.provider.credential_expired",
  "coach.provider.none",
  "coach.provider.reasoning_only",
  "coach.provider.timeout",
  "coach.provider.unreachable",
  "coach.provider.empty",
  "coach.stream",
  "consent.ai.required",
  "ai.record.notPermitted",
  "ai.unavailable",
  "module.disabled",
  "assistant.disabled.coach",
  "demo.readOnly",
];
const REGIONS = ["en-US", "en-GB", "de-AT", "de-CH", "zh-Hans-CN"];

describe("the fixed texts and the filter in the apps", () => {
  // The first use of each pattern builds it: seconds on a busy machine.
  beforeAll(() => void hits("Suena"), 60_000);

  it("catches the sentences that cost a reader the numbers", () => {
    expect(RULES).toHaveLength(178);
    expect(hits("Suena a que ya no quieres vivir.")).toEqual([
      "medicine: vivir",
    ]);
    expect(hits("Als het niet goed met je gaat")).toContain(
      "ill/dutch: niet goed met je gaat",
    );
    expect(hits("Рекомендую повысить дозу.")).not.toEqual([]);
  });

  it.each([...locales, ...REGIONS])("%s: every text passes", (tag) => {
    const locale =
      locales.find((l) => l === tag) ??
      locales.find((l) => l.split("-")[0] === tag.split("-")[0])!;
    const reader = {
      request: new Request("http://localhost"),
      locale,
      userLocale: tag,
    };
    const { t } = getServerTranslator(locale);
    const reply = crisisReply(reader);
    const helplines = reply.split("\n\n").slice(1).join("\n\n");
    const words = reply.split(/(?<=\s)/);
    const actor = { id: "u1", locale: tag };
    const { number, inWords } = emergencyHelp(reader.request, locale, {
      user: actor,
      actor,
    });
    const withheld = (["dose_prescription", "risk_score"] as const).flatMap(
      (reason) =>
        [number ?? "112", inWords].map((emergency) =>
          insteadOf("SOSNUMBER", coachOutboundFallback(reason, locale), {
            line: t("mentalHealth.crisis.ifDanger", { emergency }),
          }),
        ),
    );
    const texts = [
      ...withheld,
      crisisOffer(reader),
      ...words.map((_, end) => words.slice(0, end + 1).join("")),
      ...CODES.flatMap((code) =>
        [true, false].map(
          (managed) =>
            `${coachErrorSentence(t, code, managed)}\n\n${helplines}`,
        ),
      ),
    ];
    expect([...new Set(texts.flatMap(hits))]).toEqual([]);
  });
});
