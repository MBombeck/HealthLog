/**
 * OpenAPI route table for the screen-time read (`/api/screen-time`).
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`. Schemas come
 * from `@/lib/validations/screen-time`. The days arrive from the Android sync
 * as `SCREEN_TIME_DAY` aggregates on `POST /api/health-connect/batch`.
 */
import type { ZodOpenApiObject } from "zod-openapi";

import {
  screenTimeQuerySchema,
  screenTimeResponseSchema,
} from "@/lib/validations/screen-time";
import { dataEnvelope, recordRefusal, stdResponses } from "./shared";

export const screenTimePaths: NonNullable<ZodOpenApiObject["paths"]> = {
  "/api/screen-time": {
    get: {
      tags: ["Measurements"],
      summary: "Screen-time days (v1.51)",
      description:
        "The screen-time days of the last `days` local days, oldest first: total, evening (21:00 to midnight) and unlocks from the SCREEN_TIME, SCREEN_TIME_EVENING and PHONE_UNLOCKS measurements, the minutes per app category, and the per-app minutes while the phone's app switch is on. Figures come from Android's usage data and can differ slightly from Digital Wellbeing. Read on the measurements section of a shared record; someone reading a shared record never receives app names (`apps` is null). A query outside the bounds answers 422 `screen_time.list.invalid`.",
      requestParams: { query: screenTimeQuerySchema },
      responses: {
        "200": {
          description: "The screen-time days.",
          content: {
            "application/json": {
              schema: dataEnvelope(
                screenTimeResponseSchema,
                "ScreenTimeResponseEnvelope",
              ),
            },
          },
        },
        ...recordRefusal(),
        ...stdResponses,
      },
    },
  },
};
