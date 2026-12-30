/**
 * SparkyFitness `custom_nutrients` mapped onto HealthLog's closed catalog.
 */
import { z } from "zod/v4";

import { importValue } from "@/lib/integrations/import-value";
import {
  NUTRIENT_CATALOG,
  SYNCABLE_NUTRIENT_CODES,
  parseNutrientInputUnit,
  toCanonicalNutrientAmount,
  type NutrientCode,
} from "@/lib/nutrients/catalog";
import type { MealNutrientAmount } from "@/lib/nutrition/meals/shared";
import { ownValue } from "@/lib/own-key";

/**
 * Parse a finite number or decimal numeric string (Postgres NUMERIC columns
 * often serialise as strings). Returns null for missing/blank/non-numeric data.
 */
export function toFiniteNumber(raw: unknown): number | null {
  if (typeof raw === "number") {
    return Number.isFinite(raw) ? raw : null;
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

const MEAL_SYNCABLE_CODES: ReadonlySet<string> = new Set(
  SYNCABLE_NUTRIENT_CODES.filter((code) => code !== "water"),
);

/**
 * Exact known nutrient names accepted from `custom_nutrients`.
 * Every catalog syncable code (except `water`) is accepted by its exact code
 * and by its exact canonical English name. Anything outside this closed map is
 * ignored; no fuzzy matching is performed.
 */
const CUSTOM_NUTRIENT_NAMES: Readonly<Record<string, NutrientCode>> =
  Object.freeze({
    ...Object.fromEntries(
      [...MEAL_SYNCABLE_CODES].map((code) => [code, code as NutrientCode]),
    ),
    ...Object.fromEntries(
      [...MEAL_SYNCABLE_CODES].map((code) => [
        code.replace(/_/g, " "),
        code as NutrientCode,
      ]),
    ),
    "vitamin b1": "thiamin",
    thiamine: "thiamin",
    "vitamin b2": "riboflavin",
    "vitamin b3": "niacin",
    "vitamin b5": "pantothenic_acid",
    "vitamin b6": "vitamin_b6",
    "vitamin b7": "biotin",
    "vitamin b9": "folate",
    "vitamin b12": "vitamin_b12",
    "vitamin a": "vitamin_a",
    "vitamin c": "vitamin_c",
    "vitamin d": "vitamin_d",
    "vitamin e": "vitamin_e",
    "vitamin k": "vitamin_k",
    "dietary fiber": "fiber",
    "dietary fibre": "fiber",
    fibre: "fiber",
    sugars: "sugar",
    carbs: "carbohydrates",
    calories: "energy",
    // The names SparkyFitness seeds its own nutrient list with.
    "thiamin (b1)": "thiamin",
    "riboflavin (b2)": "riboflavin",
    "niacin (b3)": "niacin",
    "folate (b9)": "folate",
    "biotin (b7)": "biotin",
    "pantothenic acid (b5)": "pantothenic_acid",
  });

function foldNutrientName(rawName: string): string {
  return rawName.trim().toLowerCase().replace(/\s+/g, " ");
}

/**
 * The unit of each custom nutrient, by folded name. A food entry carries only
 * `{ name: amount }`; the unit lives in the account's own nutrient list.
 */
export type CustomNutrientUnits = ReadonlyMap<string, string>;

/** Read `GET /api/custom-nutrients`; `null` when it is not a list. */
export function readCustomNutrientUnits(
  payload: unknown,
): CustomNutrientUnits | null {
  if (!Array.isArray(payload)) return null;
  const units = new Map<string, string>();
  for (const item of payload) {
    const parsed = structuredCustomEntrySchema.safeParse(item);
    if (!parsed.success || !parsed.data.name || !parsed.data.unit) continue;
    units.set(foldNutrientName(parsed.data.name), parsed.data.unit);
  }
  return units;
}

function resolveExactCustomNutrientCode(rawName: string): NutrientCode | null {
  const folded = foldNutrientName(rawName);
  if (!folded) return null;
  const code = ownValue(CUSTOM_NUTRIENT_NAMES, folded);
  if (!code || !MEAL_SYNCABLE_CODES.has(code)) return null;
  return code;
}

const structuredCustomEntrySchema = z
  .object({
    name: z.string().optional(),
    value: z.unknown().optional(),
    amount: z.unknown().optional(),
    unit: z.string().optional(),
  })
  .passthrough();

/**
 * Extract catalog nutrients from `custom_nutrients`. Only entries that carry
 * both an exact known nutrient name and an explicit known unit are admitted;
 * numbers whose unit is unknown and unknown names are ignored rather than guessed.
 */
export function appendCustomNutrients(
  rawCustom: unknown,
  scale: number,
  units: CustomNutrientUnits,
  out: Record<string, MealNutrientAmount>,
): void {
  if (!rawCustom || typeof rawCustom !== "object") return;

  const admit = (rawName: string, rawVal: unknown, rawUnit: unknown) => {
    const code = resolveExactCustomNutrientCode(rawName);
    if (!code || code in out) return;
    if (typeof rawUnit !== "string") return;
    const inputUnit = parseNutrientInputUnit(rawUnit);
    if (!inputUnit) return;
    const numeric = toFiniteNumber(rawVal);
    if (numeric === null || numeric <= 0) return;
    const canonical = toCanonicalNutrientAmount(
      code,
      numeric * scale,
      inputUnit,
    );
    if (canonical === null || !Number.isFinite(canonical) || canonical <= 0) {
      return;
    }
    const rounded = importValue(canonical, 3);
    if (rounded <= 0) return;
    out[code] = { amount: rounded, unit: NUTRIENT_CATALOG[code].unit };
  };

  if (Array.isArray(rawCustom)) {
    for (const item of rawCustom) {
      const parsed = structuredCustomEntrySchema.safeParse(item);
      if (!parsed.success || !parsed.data.name) continue;
      admit(
        parsed.data.name,
        parsed.data.value ?? parsed.data.amount,
        parsed.data.unit,
      );
    }
    return;
  }

  for (const [key, val] of Object.entries(
    rawCustom as Record<string, unknown>,
  )) {
    if (val && typeof val === "object" && !Array.isArray(val)) {
      const parsed = structuredCustomEntrySchema.safeParse(val);
      if (!parsed.success) continue;
      admit(
        parsed.data.name ?? key,
        parsed.data.value ?? parsed.data.amount,
        parsed.data.unit,
      );
      continue;
    }
    // Bare number: the unit comes from the account's nutrient list, else from
    // the name itself, e.g. "Vitamin D (mcg)".
    const listed = units.get(foldNutrientName(key));
    if (listed !== undefined) {
      admit(key, val, listed);
      continue;
    }
    const unitMatch = /^(.+?)\s*\(([^()]+)\)$/.exec(
      key.replace(/\s+/g, " ").trim(),
    );
    if (!unitMatch) continue;
    admit(unitMatch[1]!, val, unitMatch[2]!);
  }
}
