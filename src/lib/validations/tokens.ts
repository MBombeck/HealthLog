import { z } from "zod/v4";

/**
 * How long an integration token lives, in days. Omitted takes the route's
 * default of a year; null means no expiry (#2346). Only the four mints below
 * use it: each issues one scope that `mayLackExpiry` admits. The MCP mint has
 * its own schema, which refuses null.
 */
const tokenLifetimeDaysSchema = z
  .number()
  .int()
  .min(1)
  .max(365)
  .nullable()
  .optional();

/**
 * Body of `POST /api/tokens/measurements` — mint a Bearer for third-party
 * measurement ingest.
 *
 * There is deliberately no `scope` field. The MCP mint next door offers a
 * closed two-value choice because its two shapes mean different things; this
 * endpoint mints one shape and only one, so the request cannot express a scope
 * at all. That is the strongest form of the no-mass-assignment rule: not a
 * field validated against an allowlist, but a field that does not exist.
 *
 * The route's default lifetime is deliberately long, because the credential is
 * pasted into something that runs unattended and an automation that stops
 * working silently is worse than one that stops working loudly. A caller can
 * ask for a shorter one, or for none by saying so (`null`).
 */
export const createMeasurementTokenSchema = z.object({
  name: z.string().min(1, "Name required").max(100),
  expiresInDays: tokenLifetimeDaysSchema,
  /**
   * Whether the HealthLog app writes this token's readings into Apple Health
   * (#1272). Off unless the person turns it on; changeable later with
   * `PATCH /api/tokens/{id}`.
   */
  mirrorToAppleHealth: z.boolean().optional(),
});

/**
 * Body of `PATCH /api/tokens/{id}`: the one setting a measurement token has.
 * Strict, so a key this route does not understand (a `permissions`, a
 * `name`) is refused rather than ignored.
 */
export const updateMeasurementTokenSchema = z.strictObject({
  mirrorToAppleHealth: z.boolean(),
});

export type CreateMeasurementTokenInput = z.infer<
  typeof createMeasurementTokenSchema
>;

/**
 * Body of `POST /api/tokens/documents` — mint a Bearer that can upload
 * documents and nothing else. The same shape as the measurement mint and for
 * the same reasons: no scope field, the same lifetimes.
 */
export const createDocumentTokenSchema = z.object({
  name: z.string().min(1, "Name required").max(100),
  expiresInDays: tokenLifetimeDaysSchema,
});

/**
 * Body of `POST /api/tokens/workouts` — mint a Bearer that can push workouts
 * and nothing else (#1054). The same shape as the other two mints and for the
 * same reasons: no scope field, the same lifetimes.
 */
export const createWorkoutTokenSchema = z.object({
  name: z.string().min(1, "Name required").max(100),
  expiresInDays: tokenLifetimeDaysSchema,
});

/**
 * Body for `POST /api/tokens/environment-home` — a token that can switch the
 * active home and nothing else (#1759). The same shape as the other mints.
 */
export const createEnvironmentHomeTokenSchema = z.object({
  name: z.string().min(1, "Name required").max(100),
  expiresInDays: tokenLifetimeDaysSchema,
});
