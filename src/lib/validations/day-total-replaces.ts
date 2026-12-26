/** `replaces` on a day total, the same on every route that takes one. */
import { z } from "zod/v4";

import { MAX_REPLACED_TOTALS } from "@/lib/measurements/day-total-replaces";

const total = z.number().finite().min(0);

/**
 * The total the device last sent for the day, null when it never sent one, or
 * the few it may have left stored when an answer got lost. The rule is
 * `@/lib/measurements/day-total-replaces`.
 */
export const dayTotalReplacesSchema = z
  .union([total, z.array(total).min(1).max(MAX_REPLACED_TOTALS)])
  .nullable()
  .meta({
    id: "DayTotalReplaces",
    description: `The total this device last sent for the day, in the entry's unit, or null when it never sent one. A device that sent a total whose answer never came sends a list: the last confirmed total and the unconfirmed ones, at most ${MAX_REPLACED_TOTALS}. An entry lower than the stored total, 0 included, is taken only when the stored one equals one of these; otherwise it is answered \`skipped\`, reason \`lower_than_stored\`: the server knows more of the day than this device does, so the device neither sends the entry again nor remembers it as sent. Without the field the last write wins, as before, and the reason never comes.`,
  });
