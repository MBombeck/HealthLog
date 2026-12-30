/**
 * The published shape of the recommended check-ups. Ids and structured
 * cadence, never sentences: every client words them in its own languages.
 */
import { z } from "zod/v4";

import {
  RECOMMENDATION_IDS,
  RECOMMENDATION_METHODS,
} from "@/lib/checkups/recommendation-rules";
import { RECOMMENDATION_COUNTRY_CHOICES } from "@/lib/settings/module-list-layout";

const checkupRecommendation = z
  .object({
    id: z
      .enum(RECOMMENDATION_IDS)
      .describe(
        "Names the check-up, not the rule: it stays the same across an age border and between countries. Send it as `recommendationId` when creating a reminder from it.",
      ),
    minAge: z.number().int().nullable().describe("Whole years, inclusive."),
    maxAge: z.number().int().nullable().describe("Whole years, inclusive."),
    condition: z
      .enum(["sexually_active"])
      .nullable()
      .describe(
        "The part of the rule the record cannot decide. Show it with the ages.",
      ),
    cadence: z
      .discriminatedUnion("kind", [
        z.object({
          kind: z.literal("interval"),
          options: z
            .array(
              z.object({
                method: z.enum(RECOMMENDATION_METHODS).nullable(),
                everyMonths: z.number().int(),
                upToMonths: z
                  .number()
                  .int()
                  .nullable()
                  .describe("Set when the source gives a span of intervals."),
              }),
            )
            .min(1)
            .describe("Equal alternatives, one of which is enough."),
        }),
        z.object({
          kind: z.literal("once"),
          doses: z
            .number()
            .int()
            .nullable()
            .describe("The doses of a one-time vaccination, else null."),
        }),
        z.object({ kind: z.literal("open") }),
      ])
      .describe("`open`: the source names no interval."),
    intervalDays: z
      .number()
      .int()
      .nullable()
      .describe(
        "What to prefill a reminder with. Null plans it once: send an `anchorDate` and no cadence.",
      ),
    source: z.object({ label: z.string(), url: z.url() }),
  })
  .meta({ id: "CheckupRecommendation" });

export const checkupRecommendationsDto = z
  .object({
    country: z
      .enum(RECOMMENDATION_COUNTRY_CHOICES)
      .describe(
        "The country in force, the account's default resolved. Change it with `recommendationCountry` on `PUT /api/settings/module-list-layout`. An account whose language has no country of its own answers `off` and may still list the lung CT and the aorta ultrasound.",
      ),
    missing: z
      .array(z.enum(["birthDate", "sex"]))
      .describe("Profile fields the rules need; `items` is empty until then."),
    items: z.array(checkupRecommendation),
    hidden: z
      .array(checkupRecommendation)
      .describe("The ones that apply and were put away by the person."),
  })
  .meta({
    id: "CheckupRecommendations",
    description:
      "The officially recommended check-ups that apply to the record. The official rule and its source, not a statement about the person.",
  });
