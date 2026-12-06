/**
 * Bodies and queries of `/api/integrations/sync-exclusions` (#1814).
 */
import { z } from "zod/v4";

import { SYNC_EXCLUSION_SOURCES } from "@/lib/sync-exclusions/service";
import { isoDateTime } from "@/lib/validations/datetime";
import { measurementTypeEnum } from "@/lib/validations/measurement";

export const syncExclusionSourceEnum = z.enum(SYNC_EXCLUSION_SOURCES);

export const listSyncExclusionsQuery = z
  .object({ source: syncExclusionSourceEnum })
  .strict();

/**
 * A metric switched off (no bounds), or a range of it ignored (both bounds,
 * `from` not after `to`).
 */
export const addSyncExclusionSchema = z
  .object({
    source: syncExclusionSourceEnum,
    type: measurementTypeEnum,
    from: isoDateTime()
      .transform((s) => new Date(s))
      .optional(),
    to: isoDateTime()
      .transform((s) => new Date(s))
      .optional(),
  })
  .strict()
  .refine((b) => (b.from === undefined) === (b.to === undefined), {
    message: "Send both from and to, or neither",
    path: ["from"],
  })
  .refine((b) => !b.from || !b.to || b.from <= b.to, {
    message: "from must be <= to",
    path: ["from"],
  });
