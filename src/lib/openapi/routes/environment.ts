/**
 * OpenAPI route table — the environmental-context module.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. Request shapes
 * come from `@/lib/validations/environment`, so the published contract and
 * the runtime parse are the same objects.
 *
 * The module stores saved homes (one of them active, v1.51 #1759) plus any
 * number of travel overrides, and a nightly job resolves a day's weather
 * against the travel override covering it, else the home that counted for
 * the day. Everything on this surface is opt-in and module-gated: with the
 * `environment` module off, every path answers 403 `module.disabled` before
 * it does anything else.
 *
 * Coordinates are rounded to 1 decimal (about 11 km) on the way in, as a
 * floor under whatever precision a client sends. That rounding is why the
 * geocode results and the stored home read back coarser than they were
 * picked.
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";

import {
  activateHomeSchema,
  environmentBackfillSchema,
  geocodeQuerySchema,
  homeLocationSchema,
  travelLocationSchema,
} from "@/lib/validations/environment";
import { ENVIRONMENT_MAX_BACKFILL_DAYS } from "@/lib/environment/service";
import { MAX_SAVED_HOMES } from "@/lib/environment/homes";
import { ENVIRONMENT_HOME_ACTIVATE_SCOPE } from "@/lib/environment/scopes";
import {
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  moduleDisabledResponse,
  notFoundResponse,
  stdResponses,
} from "./shared";
import { isoDateTime } from "@/lib/validations/datetime";

const homeLocationRequest = homeLocationSchema.meta({
  id: "EnvironmentHomeRequest",
  description:
    "The coarse home location to store. `timezone` is checked against the runtime IANA set rather than accepted as free text — a bogus zone would mis-key every stored environment day for the account. Strict: an unknown key is a 422.",
});

const travelLocationRequest = travelLocationSchema.meta({
  id: "EnvironmentTravelRequest",
  description:
    "A manual travel override covering an inclusive [startDate, endDate] range. A declared trip dominates the home fallback for every day it covers. Strict, and `startDate` must be on or before `endDate`.",
});

const backfillRequest = environmentBackfillSchema.meta({
  id: "EnvironmentBackfillRequest",
  description:
    "The span to fetch. Both bounds are optional — omitting them asks for the conservative range from the first day a home counted (`firstHomeDay`) to today, rather than a fixed reach into the past. Strict.",
});

const geocodeQuery = geocodeQuerySchema.meta({
  id: "EnvironmentGeocodeQuery",
  description: "Free-text place search, 1–120 characters after trimming.",
});

const environmentHome = z
  .object({
    lat: z
      .number()
      .describe("Coarse latitude, rounded to 1 decimal (about 11 km)."),
    lon: z.number().describe("Coarse longitude, rounded to 1 decimal."),
    label: z.string().nullable(),
    timezone: z
      .string()
      .describe(
        "The home's IANA zone. Falls back to the account's display timezone when the home was stored without one.",
      ),
    since: isoDateTime()
      .nullable()
      .describe(
        "The instant this home became active. It counts for the whole UTC day of that instant and onward; earlier days keep the home they had.",
      ),
  })
  .meta({
    id: "EnvironmentHome",
    description:
      "The account's active coarse home location. Kept beside `homes` for clients that know one home only.",
  });

const environmentSavedHome = z
  .object({
    id: z
      .string()
      .describe(
        "Stable id. Pass it to `PUT /api/environment/homes/active` to switch to this home.",
      ),
    lat: z
      .number()
      .describe("Coarse latitude, rounded to 1 decimal (about 11 km)."),
    lon: z.number().describe("Coarse longitude, rounded to 1 decimal."),
    label: z.string().nullable(),
    timezone: z.string().describe("The place's IANA zone."),
    createdAt: isoDateTime(),
  })
  .meta({
    id: "EnvironmentSavedHome",
    description: "v1.51 — one saved home.",
  });

const activateHomeRequest = activateHomeSchema.meta({
  id: "EnvironmentActivateHomeRequest",
  description: "The saved home to make active. Strict.",
});

const activeHome = z
  .object({
    activeHomeId: z.string(),
    activatedAt: isoDateTime().describe(
      "When this home became active. Unchanged when the call named the home that was already active.",
    ),
  })
  .meta({ id: "EnvironmentActiveHome" });

const environmentTravel = z
  .object({
    id: z.string(),
    startDate: z.string().describe("Inclusive YYYY-MM-DD."),
    endDate: z.string().describe("Inclusive YYYY-MM-DD."),
    lat: z.number(),
    lon: z.number(),
    label: z.string(),
  })
  .meta({
    id: "EnvironmentTravelLocation",
    description:
      "One manual travel override. Overlapping ranges are accepted — nothing on this surface refuses them.",
  });

const environmentOverview = z
  .object({
    home: environmentHome
      .nullable()
      .describe("The active home; null until a home has been set."),
    homes: z
      .array(environmentSavedHome)
      .describe("v1.51 — every saved home, oldest first."),
    activeHomeId: z
      .string()
      .nullable()
      .describe("v1.51 — the id of the active saved home; null without one."),
    firstHomeDay: z
      .string()
      .nullable()
      .describe(
        "v1.51 — the first UTC day (YYYY-MM-DD) a home counted for; the default start of a backfill. Null when no home ever did.",
      ),
    travel: z
      .array(environmentTravel)
      .describe("Every stored override, newest start date first."),
    context: z.object({
      days: z
        .number()
        .int()
        .describe("Stored daily observations for this account."),
      latestDate: z
        .string()
        .nullable()
        .describe("Day key of the newest stored observation."),
      latestFetchedAt: isoDateTime().nullable(),
    }),
    lastFetchFailure: z
      .object({
        lastFailedAt: isoDateTime().describe(
          "When the newest exhausted-retry failure gave up.",
        ),
        failures: z
          .number()
          .int()
          .describe(
            "Failures for this account on the queue inside the window.",
          ),
      })
      .nullable()
      .describe(
        "Non-null when the background fetch has been failing, so a `days: 0` count is never left to stand alone as if it meant 'nothing to see'. Deliberately carries no error text: the operator's message can name internals. Also null when there is no queue to ask at all — absence of a queue is not a failing queue.",
      ),
    attribution: z
      .string()
      .describe(
        "Upstream attribution string. Display it wherever the observations are shown.",
      ),
    airQuality: z
      .object({
        enabled: z
          .boolean()
          .describe(
            "The account's switch (`PATCH /api/environment/preferences`).",
          ),
        operatorDisabled: z
          .boolean()
          .describe(
            "True when the operator turned air quality off for the instance; the account switch then has no effect.",
          ),
        days: z
          .number()
          .int()
          .describe(
            "Stored days the air-quality feed returned hourly values for.",
          ),
        latestDate: z
          .string()
          .nullable()
          .describe("Newest such day (YYYY-MM-DD)."),
        domain: z
          .string()
          .nullable()
          .describe(
            "The model domain of that day: `cams_europe` (about 11 km, with pollen) or `cams_global` (about 45 km, no pollen).",
          ),
        history: z
          .object({
            total: z
              .number()
              .int()
              .describe(
                "Past days with entries the source can serve at their place (from 2013 in Europe, from August 2022 elsewhere). Older days stay without values.",
              ),
            done: z
              .number()
              .int()
              .describe("Of those, the days whose air quality is stored."),
            complete: z
              .boolean()
              .describe("True when nothing the source serves is left."),
            checkedAt: z
              .string()
              .describe("ISO instant of the run that counted them."),
          })
          .nullable()
          .describe(
            "Progress of the background backfill that fills air quality for every past day with entries. Null before its first run and while air quality is off.",
          ),
      })
      .describe("v1.42 — the air-quality part of the module."),
    latestDay: z
      .object({
        date: z.string().describe("YYYY-MM-DD of the newest stored day."),
        tempMin: z.number().nullable(),
        tempMax: z.number().nullable(),
        apparentMax: z
          .number()
          .nullable()
          .describe("Daily feels-like maximum, °C."),
        hotNight: z
          .boolean()
          .describe(
            "v1.51 — a warm night for the place: the minimum at or above 20 °C and above the 90th percentile of the nights at the same place in the same season (the date ±15 days) of the two years before; without 14 of those, of its nights below 20 °C in the past year; with fewer than 14 of either, false. The same rule counts the Coach and MCP hotNights.",
          ),
        airQuality: z
          .object({
            pm25Mean: z
              .number()
              .nullable()
              .describe("PM2.5 daily mean, µg/m³."),
            pm10Mean: z.number().nullable().describe("PM10 daily mean, µg/m³."),
            no2Mean: z.number().nullable().describe("NO2 daily mean, µg/m³."),
            o3Max8h: z
              .number()
              .nullable()
              .describe("Ozone, highest 8-hour running mean, µg/m³."),
            eaqiMax: z
              .number()
              .nullable()
              .describe("European air-quality index, daily maximum."),
            uvIndexMax: z.number().nullable(),
            dustMax: z.number().nullable().describe("Dust, µg/m³."),
            pollen: z
              .object({
                alder: z.number().nullable(),
                birch: z.number().nullable(),
                grass: z.number().nullable(),
                mugwort: z.number().nullable(),
                olive: z.number().nullable(),
                ragweed: z.number().nullable(),
              })
              .describe(
                "Daily maxima, grains/m³; null where not covered (outside Europe, before mid 2022).",
              ),
          })
          .nullable()
          .describe(
            "Null while air quality is off for the account or the instance, and for a day whose air-quality part was not fetched yet. Null values inside mean not covered, never zero.",
          ),
      })
      .nullable()
      .describe(
        "v1.42 — the newest stored day, usually yesterday or the day before. West of Europe it can be a day still running at the place, stored from the archive's model values and overwritten by later runs. Null when nothing is stored.",
      ),
    attributions: z
      .array(z.string())
      .describe(
        "v1.42 — every attribution line, weather first; the air-quality lines (Open-Meteo, Copernicus) while air quality is on. Display them wherever the values are shown.",
      ),
  })
  .meta({
    id: "EnvironmentOverview",
    description:
      "The module overview: the active home, the saved homes, travel overrides, a count of stored observations, and whether the background fetch is healthy.",
  });

const geocodeResult = z
  .object({
    lat: z.number().describe("Coarse latitude, rounded to 1 decimal."),
    lon: z.number().describe("Coarse longitude, rounded to 1 decimal."),
    label: z
      .string()
      .describe(
        'Assembled from name, region and country, e.g. "City, Region, Country".',
      ),
    timezone: z
      .string()
      .describe(
        'IANA zone for the place, or the literal `"auto"` when the upstream feed reported none.',
      ),
  })
  .meta({ id: "EnvironmentGeocodeResult" });

// v1.42 (#615) — the per-user environment switches.
const environmentPreferencesRequest = z
  .object({
    airQualityEnabled: z
      .boolean()
      .describe("Fetch and show air quality, pollen and UV for this account."),
  })
  .strict()
  .meta({ id: "EnvironmentPreferencesRequest" });

const environmentPreferences = z
  .object({
    airQualityEnabled: z.boolean(),
    operatorDisabled: z
      .boolean()
      .describe(
        "True when the operator turned air quality off for the whole instance; the account switch then has no effect.",
      ),
  })
  .meta({ id: "EnvironmentPreferences" });

export const environmentPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/environment/preferences": {
    patch: {
      tags: ["Environment"],
      summary: "Change the environment switches",
      description:
        "Turns the air-quality part of the module on or off for this account (on by default). Off means the nightly fetch skips the air-quality feed, and the overview, the Coach, MCP and the correlations leave the air-quality values out; days already stored keep theirs. Turning it on queues a refresh, and the nightly gap fill catches up on older days. Module-gated. Strict body: an unknown key is a 422.",
      requestBody: {
        required: true,
        content: {
          "application/json": { schema: environmentPreferencesRequest },
        },
      },
      responses: {
        "200": {
          description: "The stored switches.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                environmentPreferences,
                "EnvironmentPreferencesEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        ...stdResponses,
      },
    },
  },
  "/api/environment": {
    get: {
      tags: ["Environment"],
      summary: "Read the environmental-context overview",
      description:
        "The account's home location, its travel overrides, how many daily observations are stored, and whether the background fetch has been failing. Module-gated. Not delegable — this is the caller's own configuration.",
      responses: {
        "200": {
          description: "The module overview.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                environmentOverview,
                "EnvironmentOverviewEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        ...stdResponses,
      },
    },
  },
  "/api/environment/home": {
    put: {
      tags: ["Environment"],
      summary: "Set the coarse home location",
      description:
        "Saves the picked city as a home (or reuses the saved home for the same place, name and zone) and makes it active. Coordinates are rounded to 1 decimal (about 11 km) server-side regardless of what was sent.\n\nSince v1.51 an account keeps several homes. Activation counts for the whole current UTC day; earlier days keep the home they had, and a travel override still wins for its dates. `since` is the instant the home became active; calling this again for the active home changes nothing and returns the same `since`.\n\nOn a switch a lookback fetch is enqueued so recent days populate without waiting for the nightly tick. That enqueue is best-effort — it no-ops cleanly when no worker is bound and the response is a 200 either way.\n\nBody cap 4 KiB. Module-gated.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: homeLocationRequest } },
      },
      responses: {
        "200": {
          description: "The stored home, echoed back with its coarse values.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ home: environmentHome }),
                "EnvironmentHomeEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        ...notFoundResponse("Home", "environment.home.not_found"),
        "409": {
          description: `The place is new and the account already holds ${MAX_SAVED_HOMES} saved homes. \`meta.errorCode\` = \`environment.home.limit_reached\`.`,
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed; `meta.errorCode` = `environment.invalid`, with every issue listed. An out-of-range coordinate, an empty or over-long label, an unknown key, or a `timezone` the runtime IANA set does not recognise all land here.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/homes": {
    post: {
      tags: ["Environment"],
      summary: "Save a home",
      description: `v1.51 — saves a home without switching to it, unless it is the account's first, which becomes active at once. Same body as \`PUT /api/environment/home\`. Saving the same place, name and zone again returns the saved home with 200 and adds nothing. At most ${MAX_SAVED_HOMES} saved homes. The list rides \`GET /api/environment\`. Body cap 4 KiB. Module-gated.`,
      requestBody: {
        required: true,
        content: { "application/json": { schema: homeLocationRequest } },
      },
      responses: {
        "200": {
          description: "The same place was saved before; that home.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ home: environmentSavedHome }),
                "EnvironmentSavedHomeEnvelope",
              ),
            },
          },
        },
        "201": {
          description: "The new saved home.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ home: environmentSavedHome }),
                "EnvironmentSavedHomeCreatedEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "409": {
          description: `The account already holds ${MAX_SAVED_HOMES} saved homes. \`meta.errorCode\` = \`environment.home.limit_reached\`.`,
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed; `meta.errorCode` = `environment.invalid`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/homes/active": {
    put: {
      tags: ["Environment"],
      summary: "Switch the active home",
      description: `v1.51 — makes a saved home the active one. The switch counts for the whole current UTC day: the last switch of a day wins, earlier days keep the home they had, and a travel override still wins for its dates. Naming the home that is already active answers the same \`activatedAt\` and records nothing, so an automation that fires twice is harmless. A switch is written to the audit log and queues a refresh of recent days.\n\n**Narrow token.** Also reachable with an \`${ENVIRONMENT_HOME_ACTIVATE_SCOPE}\` Bearer (minted at \`POST /api/tokens/environment-home\`), which reaches this route and no other. The home ids come from Settings or \`GET /api/environment\`.\n\n\`\`\`\ncurl -X PUT https://healthlog.example/api/environment/homes/active \\\n  -H "Authorization: Bearer hlk_…" \\\n  -H "Content-Type: application/json" \\\n  -d '{"homeId":"<id>"}'\n\`\`\`\n\nThirty switches an hour per account. Module-gated.`,
      requestBody: {
        required: true,
        content: { "application/json": { schema: activateHomeRequest } },
      },
      responses: {
        "200": {
          description: "The active home and when it became active.",
          content: {
            "application/json": {
              schema: dataEnvelope(activeHome, "EnvironmentActiveHomeEnvelope"),
            },
          },
        },
        ...moduleDisabledResponse,
        "404": {
          description:
            "No saved home with that id on this account. `meta.errorCode` = `environment.home.not_found`. Also the answer for another account's id.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed; `meta.errorCode` = `environment.invalid`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "429": {
          description:
            "More than thirty switches in an hour. `meta.errorCode` = `environment.home.rate_limited`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/homes/{id}": {
    delete: {
      tags: ["Environment"],
      summary: "Remove a saved home",
      description:
        "v1.51 — removes a saved home that is not active. The days it counted for keep their own copy of the place, so no stored day changes. Module-gated.",
      requestParams: {
        path: z.object({ id: z.string().describe("Saved-home id.") }),
      },
      responses: {
        "200": {
          description: "Removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeleteEnvironmentHomeEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "404": {
          description:
            "No such saved home for this account. `meta.errorCode` = `environment.home.not_found`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "409": {
          description:
            "The home is the active one. `meta.errorCode` = `environment.home.active`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
  "/api/environment/backfill": {
    post: {
      tags: ["Environment"],
      summary: "Enqueue a historical environment fetch",
      description: `Asks the worker to fetch and store past days rather than waiting for the rolling nightly lookback. Returns 202 — the work has been QUEUED, not done; poll \`GET /api/environment\` and watch \`context.days\`.\n\nAn omitted bound defaults to the conservative \`[homeSince .. today]\` range. An explicit start earlier than \`homeSince\` is accepted and then resolves to a skip inside the worker: the span cannot fabricate weather for the pre-home past, so a wide range can legitimately return \`enqueued: true\` and add no days at all.\n\nThe span is capped at ${ENVIRONMENT_MAX_BACKFILL_DAYS} days, and the worker re-checks the cap independently. Body cap 4 KiB. Module-gated, and it draws on the shared analytics-read rate bucket.\n\nEvery backfill draws on the instance-wide Open-Meteo budget, so one account is held to three a rolling hour (429 \`environment.backfill_rate_limited\`), at most one queued backfill per twenty-minute slot (409 \`environment.backfill_pending\`), and, inside the worker, its own share of the daily request budget; days the share does not reach are filled by the nightly run.`,
      requestBody: {
        required: true,
        content: { "application/json": { schema: backfillRequest } },
      },
      responses: {
        "202": {
          description:
            "Accepted and queued. `enqueued` is false when no worker is bound to take it — the request still succeeded, nothing will run.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({
                  enqueued: z.boolean(),
                  startDate: z
                    .string()
                    .describe("The resolved start, after defaulting."),
                  endDate: z
                    .string()
                    .describe("The resolved end, after defaulting."),
                  spanDays: z.number().int(),
                }),
                "EnvironmentBackfillEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "409": {
          description:
            "No home location is set, so there is nothing to resolve the days against (`meta.errorCode` = `environment.no_home`), or a backfill for this account is already queued in the current twenty-minute slot (`environment.backfill_pending`).",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed. `meta.errorCode` = `environment.invalid` for a malformed body, an unknown key or a start after the end; `environment.range_too_large` when the resolved span exceeds the day cap.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/geocode": {
    get: {
      tags: ["Environment"],
      summary: "Search a place for the home-location picker",
      description:
        "Forward-geocodes free text to at most five coarse matches. The lookup runs server-side on purpose: the browser never talks to the upstream host, so the CSP needs no third-party entry.\n\nA failed or empty upstream answer is `results: []`, not an error — the picker shows 'no match' rather than a broken state, and the caller cannot distinguish 'nothing matched' from 'the feed was unreachable'.\n\nModule-gated, and it draws on the shared analytics-read rate bucket so a runaway autocomplete loop is capped.",
      requestParams: { query: geocodeQuery },
      responses: {
        "200": {
          description: "Matches, possibly empty.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ results: z.array(geocodeResult) }),
                "EnvironmentGeocodeEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        ...stdResponses,
        "422": {
          description:
            "`q` was missing, empty after trimming, or longer than 120 characters. `meta.errorCode` = `environment.invalid`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/travel": {
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Environment"],
      summary: "Add a travel override",
      description:
        "Declares that the account was somewhere other than home for an inclusive date range; the days it covers resolve against this location instead. Coordinates are rounded to 1 decimal (about 11 km) server-side.\n\nAdding one enqueues a refresh over exactly the declared window so its days re-resolve. Nothing checks for overlap with an existing override — two ranges covering the same day are accepted, and the worker picks between them.\n\nBody cap 4 KiB. Module-gated. Since v1.51.0 a repeat under the same `Idempotency-Key` returns the first answer; an older server ignores the header and writes a second time.",
      requestBody: {
        required: true,
        content: { "application/json": { schema: travelLocationRequest } },
      },
      responses: {
        ...idempotentWrite(),
        "201": {
          description: "The stored override.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                environmentTravel,
                "CreateEnvironmentTravelEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "413": {
          description: "Body exceeds 4 KiB.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        "415": {
          description: "`Content-Type` is not `application/json`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
        "422": {
          description:
            "Validation failed; `meta.errorCode` = `environment.invalid`. Covers an out-of-range coordinate, a malformed date, an unknown key, and `startDate` after `endDate`.",
          content: { "application/json": { schema: errorEnvelope } },
        },
      },
    },
  },
  "/api/environment/travel/{id}": {
    delete: {
      tags: ["Environment"],
      summary: "Remove a travel override",
      description:
        "Owner-scoped: the delete matches on the id AND the caller's user id, so one account can never remove another's override — a cross-account id is a 404, same as one that never existed.\n\nHard delete, not a tombstone, and NOT idempotent in the usual sense: a second delete of the same id answers 404 rather than 200.\n\nRemoving an override does NOT re-resolve the days it used to cover; they keep whatever weather was stored for them until a backfill is asked for. Module-gated.",
      requestParams: {
        path: z.object({ id: z.string().describe("Travel-override id.") }),
      },
      responses: {
        "200": {
          description: "Removed.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                z.object({ deleted: z.boolean() }),
                "DeleteEnvironmentTravelEnvelope",
              ),
            },
          },
        },
        ...moduleDisabledResponse,
        "404": {
          description:
            "No such override for this account. `meta.errorCode` = `environment.travel.not_found`. Also the answer for an id owned by somebody else — existence is not leaked.",
          content: { "application/json": { schema: errorEnvelope } },
        },
        ...stdResponses,
      },
    },
  },
};
