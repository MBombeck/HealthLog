/**
 * Meal entries (#1116): the vocabulary both the server and the client read.
 * No imports beyond types, so a client component can take it.
 */

export const MEAL_TYPES = [
  "breakfast",
  "lunch",
  "dinner",
  "snack",
  "unknown",
] as const;

export type MealType = (typeof MEAL_TYPES)[number];

export function isMealType(value: unknown): value is MealType {
  return (
    typeof value === "string" &&
    (MEAL_TYPES as readonly string[]).includes(value)
  );
}

/** Where a meal came from; resolved from the credential or connector, never the body. */
export const MEAL_SOURCE = {
  APPLE_HEALTH: "APPLE_HEALTH",
  HEALTH_CONNECT: "HEALTH_CONNECT",
  EXTERNAL: "EXTERNAL",
  SPARKYFITNESS: "SPARKYFITNESS",
} as const;

export type MealSource = (typeof MEAL_SOURCE)[keyof typeof MEAL_SOURCE];

/** The after-meal windows a reader may pick, in hours; 3 is the default. */
export const MEAL_AFTER_HOURS = [1, 2, 3, 6] as const;
export const MEAL_AFTER_DEFAULT_HOURS = 3;
/** The comparison window before a meal, in minutes. */
export const MEAL_BEFORE_MINUTES = 30;

/** Longest stored name, after trimming. */
export const MEAL_NAME_MAX = 200;

export interface MealNutrientAmount {
  amount: number;
  unit: string;
}

/** One meal on the wire (`GET /api/nutrition/meals`). */
export interface MealEntryDTO {
  id: string;
  occurredAt: string;
  endedAt: string | null;
  name: string | null;
  mealType: MealType;
  source: MealSource;
  nutrients: Record<string, MealNutrientAmount>;
}

/** Why a part of a meal does not replace it (`./state`). */
export const WOULD_LOSE_NUTRIENTS = "would_lose_nutrients";
/** Stored states an entry's `replaces` may name at most. */
export const MAX_NAMED_STATES = 4;
