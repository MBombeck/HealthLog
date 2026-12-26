/**
 * OpenAPI paths of the guided home blood pressure week. The schemas are the
 * wire's own (`src/lib/validations/bp-home-week.ts`).
 */
import { z } from "zod/v4";
import type { ZodOpenApiObject } from "zod-openapi";

import {
  bpHomeWeekResponseSchema,
  bpHomeWeekStartSchema,
} from "@/lib/validations/bp-home-week";

import {
  dataEnvelope,
  errorEnvelope,
  idempotencyKeyParameter,
  idempotentWrite,
  recordRefusal,
  recordWriteRateLimitResponse,
  stdResponses,
} from "./shared";

const json = (schema: z.ZodType) => ({ "application/json": { schema } });

export const bpHomeWeekPaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/measurements/blood-pressure/home-week": {
    get: {
      tags: ["Measurements"],
      summary: "The guided home blood pressure week",
      description:
        "The newest week that was not cancelled: while it is planned or running, and for 30 days after its last day; else `week` is null. Seven days of two readings each morning and evening after the home monitoring schedule of the ESH position paper (Parati et al., J Hypertens 2021;39:1742). Which readings count, the state of each window and the means are worked out here on every read, so a corrected or late reading changes them at once; a client renders them as given. The rules: the windows are those of the time-of-day read (04:00 to 11:59 and 18:00 to 03:59, a reading at 01:00 is the evening before), on the reading's own zone when it has one, else the zone the profile was set to when it was taken; a reading is a systolic with the nearest diastolic of the same source within five minutes; a watch, band or ring never counts unless the reading was typed in by hand, and any other device is taken for a cuff; one source a window, the best on the record's source order that has a pair there, else the best whose reading waits for its second, else the best with a reading, so a synced cuff in the morning and typed readings in the evening both count; day 1 never counts (the app's own rule, which the paper leaves open); the first reading with another 45 seconds to 10 minutes after it makes the pair of its window, and readings typed in by hand have no minimum distance. Behind the feature key `measurements.bp-home-week`. Auth via cookie or Bearer.",
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The week, or null.",
          content: json(
            dataEnvelope(bpHomeWeekResponseSchema, "GetBpHomeWeekResponse"),
          ),
        },
        ...stdResponses,
      },
    },
    post: {
      parameters: [idempotencyKeyParameter],
      tags: ["Measurements"],
      summary: "Start a home blood pressure week",
      description:
        "Starts a week of seven days in the record's time zone. With `reminders` the server sends at most one MEASUREMENT_REMINDER push per window, in the hour chosen, and none once the window has its pair; its iOS category is `BP_HOME_WEEK` and it carries `bpHomeWeekId` and `bpHomeWeekSlot`. Honours `Idempotency-Key`. Needs MANAGE on a shared record. Audits as `measurement.bp-home-week.start`.",
      requestBody: { required: true, content: json(bpHomeWeekStartSchema) },
      responses: {
        "409": {
          ...idempotentWrite()["409"],
          description: `A week is already planned or running (\`bpHomeWeek.alreadyActive\`); read it with GET. Or: ${idempotentWrite()["409"].description}`,
        },
        ...recordRefusal(),
        "201": {
          description: "The started week.",
          content: json(
            dataEnvelope(bpHomeWeekResponseSchema, "StartBpHomeWeekResponse"),
          ),
        },
        ...stdResponses,
        ...recordWriteRateLimitResponse,
      },
    },
  },
  "/api/measurements/blood-pressure/home-week/{id}/cancel": {
    post: {
      tags: ["Measurements"],
      summary: "End a home blood pressure week early",
      description:
        "The week then stands as it stood and no reminder follows; every reading stays. A repeat answers the same cancelled week. Audits as `measurement.bp-home-week.cancel`.",
      requestParams: { path: z.object({ id: z.string() }) },
      responses: {
        ...recordRefusal(),
        "200": {
          description: "The cancelled week.",
          content: json(
            dataEnvelope(bpHomeWeekResponseSchema, "CancelBpHomeWeekResponse"),
          ),
        },
        "404": {
          description: "No such week on this record (`bpHomeWeek.notFound`).",
          content: json(errorEnvelope),
        },
        "409": {
          description: "The week is already over (`bpHomeWeek.notActive`).",
          content: json(errorEnvelope),
        },
        ...stdResponses,
        ...recordWriteRateLimitResponse,
      },
    },
  },
};
