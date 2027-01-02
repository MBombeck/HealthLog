/**
 * What `GET /api/medications/{id}/dose-history?earlierSlots=true` adds for a
 * form that logs a dose for an earlier time.
 */
import { z } from "zod/v4";

import { isoDateTime } from "@/lib/validations/datetime";

import { slotDoseField } from "./slot-dose";

export const doseHistoryMissedAfter = isoDateTime()
  .optional()
  .describe(
    "Since v1.51.0, on a slot row and only with `earlierSlots=true`: the last instant the dose can be taken, from the slot's own dose window. Past it an unanswered dose is `missed`. `state` says how the slot stands now; a form that logs a dose for an earlier time compares that time with this instant instead.",
  );

export const earlierSlotsFields = {
  earlierSlots: z
    .array(
      z.object({
        at: isoDateTime(),
        timeOfDay: z.string(),
        missedAfter: isoDateTime().describe(
          "The last instant the dose could be taken, as on a slot row.",
        ),
        slotDose: slotDoseField,
      }),
    )
    .optional()
    .describe(
      "Since v1.51.0, only with `earlierSlots=true`: the scheduled slots in the window from before the medication's `createdAt` that no recorded row answers. They are not in `rows`, because nobody was expected to record them, and they never count as missed. A dose logged afterwards for such a slot counts for it like any other: send it with `scheduledFor` (or `forceSlotInstant`).",
    ),
  addedAt: isoDateTime()
    .optional()
    .describe(
      "Since v1.51.0, beside `earlierSlots`: the medication's `createdAt`. For a dose logged at a later time than this the `earlierSlots` stand behind the regular slots; for an earlier time they count like any other.",
    ),
  openDoses: z
    .array(
      z.object({
        at: isoDateTime(),
        timeOfDay: z.string(),
        missedAfter: isoDateTime().describe(
          "The last instant a take answers the dose. Offer it only for a take up to then.",
        ),
        slotDose: slotDoseField,
      }),
    )
    .optional()
    .describe(
      "Since v1.51.0, only with `earlierSlots=true`: the doses a take in the window can still answer, from whatever day: a scheduled one whose time has come and that is not answered, also from before `from`, and the open dose of a plan counted from the last one, also when it is the only plan. A dose can stand in `rows` too; match by `at`. A form that finds none in `rows` offers these before it files a take as an extra dose.",
    ),
};
