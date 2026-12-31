/** The direction of one line of `GET /api/timeline`, shared by its kinds. */
import { z } from "zod/v4";

/** Up or down over the span shown; absent without a real change. */
export const timelineDirection = z
  .enum(["up", "down"])
  .optional()
  .describe(
    "Which way the value really moved over the span shown: its days at the start against its days at the end (up to thirty each, up to a quarter of a year for a value measured more rarely, seven measured at least). Absent otherwise, also once the value has come back to where it started. Show it as a neutral sign beside the last value; it is a direction, never a judgement.",
  );
