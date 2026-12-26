/**
 * Treatment series request validation, the source of truth for the
 * `/api/treatment-series*` wire contract (the OpenAPI registry reuses these).
 *
 * `userId` is never a body field. The title is the one required field on a
 * create: a series nobody can name is not findable. Every count, the status
 * and the session dates are derived on the server and are not accepted here.
 */
import { z } from "zod/v4";
import { dateOnlyDayKey } from "@/lib/validations/date-only";

import { encounterKindEnum } from "@/lib/validations/encounters";

const id = z.string().min(1).max(40);

/** A calendar day, `YYYY-MM-DD`, between 1900 and ten years ahead. */
const day = dateOnlyDayKey().refine(
  (value) =>
    value >= "1900-01-01" &&
    value <= `${new Date().getUTCFullYear() + 10}-12-31`,
  { message: "must be a plausible date" },
);

/**
 * The conditions the series treats, replacing the whole set: an empty array
 * unlinks every one. Bounded at the link service's own cap, the one a visit's
 * `episodeIds` has.
 */
const episodeIds = z.array(id).max(100).optional().meta({
  description:
    "The conditions the series treats, replacing the whole set; an empty array unlinks every one. Up to 100, the cap a visit's `episodeIds` has.",
});

/**
 * Deprecated since 1.51, removed in 1.53 at the earliest: the one condition
 * an older client sends. Read as `episodeIds` of that one id (null: none);
 * naming both is a 422, since the two could disagree.
 */
const episodeId = id.nullable().optional().meta({
  deprecated: true,
  description:
    "Deprecated since 1.51, removed in 1.53 at the earliest: one condition, read as `episodeIds` of that one id (null: none). Send `episodeIds`.",
});

const oneConditionField = (b: {
  episodeId?: string | null;
  episodeIds?: string[];
}) => b.episodeId === undefined || b.episodeIds === undefined;

const ONE_CONDITION_FIELD = {
  path: ["episodeIds"],
  message: "send episodeIds or the deprecated episodeId, not both",
};

const title = z.string().trim().min(1).max(200);
const note = z.string().max(4000).nullable().optional();
/** Up to a few hundred: a year of daily radiation is the long end. */
const plannedSessions = z.number().int().min(1).max(500).nullable().optional();

export const treatmentSeriesCreateSchema = z
  .object({
    title,
    kind: encounterKindEnum.optional().default("THERAPY"),
    plannedSessions,
    startsOn: day,
    validUntil: day.nullable().optional(),
    prescriberId: id.nullable().optional(),
    performerId: id.nullable().optional(),
    episodeIds,
    episodeId,
    note,
  })
  .strict()
  .refine((b) => !b.validUntil || b.validUntil >= b.startsOn, {
    path: ["validUntil"],
    message: "validUntil must be on or after startsOn",
  })
  .refine(oneConditionField, ONE_CONDITION_FIELD);

export type TreatmentSeriesCreate = z.infer<typeof treatmentSeriesCreateSchema>;

/**
 * Partial edit; an omitted key is left alone, an explicit null clears it.
 * `endedOn` is "End series" (a day) or reopening it (null). A body naming
 * nothing is a 422.
 */
export const treatmentSeriesUpdateSchema = z
  .object({
    title: title.optional(),
    kind: encounterKindEnum.optional(),
    plannedSessions,
    startsOn: day.optional(),
    validUntil: day.nullable().optional(),
    endedOn: day.nullable().optional(),
    prescriberId: id.nullable().optional(),
    performerId: id.nullable().optional(),
    episodeIds,
    episodeId,
    note,
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "name at least one field to change",
  })
  .refine(oneConditionField, ONE_CONDITION_FIELD);

export type TreatmentSeriesUpdate = z.infer<typeof treatmentSeriesUpdateSchema>;

/**
 * The condition set a create or edit names, from either field: undefined to
 * leave it alone, an array to replace it with.
 */
export function requestedEpisodeIds(body: {
  episodeIds?: string[];
  episodeId?: string | null;
}): string[] | undefined {
  if (body.episodeIds !== undefined) return [...new Set(body.episodeIds)];
  if (body.episodeId === undefined) return undefined;
  return body.episodeId === null ? [] : [body.episodeId];
}

export const treatmentSeriesListQuerySchema = z
  .object({
    /** Only the series that name this condition episode among theirs. */
    episodeId: id.optional(),
  })
  .strict();
