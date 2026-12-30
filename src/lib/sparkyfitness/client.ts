/**
 * SparkyFitness read-only HTTP client and payload parser (v1.14.1 interface).
 *
 * Reads three endpoints using header `X-API-Key: <read-only key>`:
 *   - `GET {base}/api/food-entries/range/{from}/{to}` (YYYY-MM-DD): returns an
 *     array of food rows without paging. Nutrient values are per `serving_size`
 *     and scaled by `quantity / serving_size`. A missing or zero `serving_size`
 *     makes a row unusable: it is skipped and counted, never guessed.
 *   - `GET {base}/api/v2/measurements/water-intake/{date}`: returns one day's
 *     water intake in ml.
 *   - `GET {base}/api/custom-nutrients`: the account's own nutrients with their
 *     units; a food row carries only name and amount for them.
 *
 * The upstream interface changes frequently: every response is parsed with Zod,
 * unknown fields are tolerated via `.passthrough()`, non-array food-entry
 * payloads are refused loudly, and malformed/truncated answers throw so the
 * sync never mistakes a broken response for deletions.
 *
 * Every outbound request goes through `safeFetch` with exact private-origin
 * policy (`SPARKYFITNESS_PRIVATE_ORIGINS`), a body cap, and a timeout.
 */
import { z } from "zod/v4";

import { readBodyCapped } from "@/lib/http/read-capped";
import { importValue } from "@/lib/integrations/import-value";
import {
  NUTRIENT_CATALOG,
  parseNutrientInputUnit,
  toCanonicalNutrientAmount,
  type NutrientCode,
  type NutrientInputUnitCode,
} from "@/lib/nutrients/catalog";
import type {
  MealNutrientAmount,
  MealType,
} from "@/lib/nutrition/meals/shared";
import type { MealWriteEntry } from "@/lib/nutrition/meals/write";
import { ownRecord, ownValue } from "@/lib/own-key";
import { SafeFetchError, safeFetch } from "@/lib/safe-fetch";
import { isCalendarDateKey } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE, isValidTimezone } from "@/lib/tz/format";
import { zonedWallClockToUtc } from "@/lib/tz/wall-clock";

import {
  appendCustomNutrients,
  readCustomNutrientUnits,
  toFiniteNumber,
  type CustomNutrientUnits,
} from "./custom-nutrients";
import {
  configuredSparkyFitnessPrivateOrigins,
  evaluateSparkyFitnessUrl,
} from "./origin";

/** Default per-request timeout for SparkyFitness HTTP calls. */
export const SPARKYFITNESS_TIMEOUT_MS = 15_000;

/**
 * Maximum response body size accepted from SparkyFitness. A full month of food
 * entries stays well below this cap; it prevents a runaway stream from holding
 * worker memory until timeout.
 */
export const SPARKYFITNESS_MAX_BODY_BYTES = 16 * 1024 * 1024;

export interface SparkyFitnessConnection {
  baseUrl: string;
  apiKey: string;
}

export type SparkyFitnessErrorKind =
  "http" | "oversized" | "invalid_json" | "invalid_payload";

/** Raised when SparkyFitness answers non-2xx or with a malformed/truncated body. */
export class SparkyFitnessApiError extends Error {
  readonly status: number | null;
  readonly kind: SparkyFitnessErrorKind;
  constructor(
    message: string,
    status: number | null,
    kind: SparkyFitnessErrorKind = "http",
  ) {
    super(message);
    this.name = "SparkyFitnessApiError";
    this.status = status;
    this.kind = kind;
  }
}

/** Raised when the target origin is private and not operator-approved, or invalid. */
export class SparkyFitnessPolicyError extends Error {
  readonly reasonCode: string;
  constructor(reasonCode: string) {
    super(reasonCode);
    this.name = "SparkyFitnessPolicyError";
    this.reasonCode = reasonCode;
  }
}

// ── Wire parsing helpers ─────────────────────────────────────────────

/** Validate `YYYY-MM-DD` (or an ISO timestamp starting with it) as a real date. */
function parseEntryDate(raw: unknown): {
  dateKey: string;
  year: number;
  month: number;
  day: number;
} | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  const match = /^(\d{4}-\d{2}-\d{2})(?:$|T)/.exec(trimmed);
  if (!match) return null;
  const dateKey = match[1]!;
  if (!isCalendarDateKey(dateKey)) return null;
  const [year, month, day] = dateKey.split("-").map(Number);
  return { dateKey, year: year!, month: month!, day: day! };
}

/** Parse `HH:MM` or `HH:MM:SS(.sss)?` without a timezone. */
function parseEntryTime(raw: unknown): {
  hour: number;
  minute: number;
  second: number;
} | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/.exec(trimmed);
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  const second = match[3] ? Number(match[3]) : 0;
  if (
    !Number.isInteger(hour) ||
    hour < 0 ||
    hour > 23 ||
    !Number.isInteger(minute) ||
    minute < 0 ||
    minute > 59 ||
    !Number.isInteger(second) ||
    second < 0 ||
    second > 59
  ) {
    return null;
  }
  return { hour, minute, second };
}

function normaliseMealType(raw: unknown): MealType {
  if (typeof raw !== "string") return "unknown";
  switch (raw.trim().toLowerCase()) {
    case "breakfast":
      return "breakfast";
    case "lunch":
      return "lunch";
    case "dinner":
      return "dinner";
    case "snack":
    case "snacks":
      return "snack";
    default:
      return "unknown";
  }
}

function normaliseEntryId(raw: unknown): string | null {
  if (typeof raw === "number") {
    if (!Number.isInteger(raw) || raw < 0) return null;
    return String(raw);
  }
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 && trimmed.length <= 190 ? trimmed : null;
  }
  return null;
}

/** Canonical externalId for a SparkyFitness food entry row. */
export function sparkyExternalId(id: string): string {
  return `sf:${id}`;
}

/**
 * Resolve `entry_date` + nullable `entry_time` in the user's profile timezone.
 *
 * Existing HealthLog meal paths only receive full timestamps from HealthKit or
 * Health Connect and have no time-less meal representation. When SparkyFitness
 * returns a null or empty `entry_time`, we anchor the entry at 12:00 local time
 * in the user's profile timezone so it always falls on the right local calendar
 * day across DST transitions without inventing a meal-specific clock time.
 */
export function resolveSparkyOccurredAt(
  date: { year: number; month: number; day: number },
  time: { hour: number; minute: number; second: number } | null,
  timezone: string,
): Date {
  const tz = isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE;
  const clock = time ?? { hour: 12, minute: 0, second: 0 };
  return zonedWallClockToUtc(
    {
      year: date.year,
      month: date.month,
      day: date.day,
      hour: clock.hour,
      minute: clock.minute,
      second: clock.second,
    },
    tz,
  );
}

// ── Nutrient field & custom_nutrients mapping ────────────────────────

interface StandardNutrientField {
  code: NutrientCode;
  /** Candidate JSON field names on a SparkyFitness food entry, priority order. */
  keys: readonly string[];
  /** Wire unit on SparkyFitness; converted via `toCanonicalNutrientAmount`. */
  unit: NutrientInputUnitCode;
}

/**
 * Standard food-entry nutrient fields mapped onto HealthLog's closed catalog.
 * Water is excluded here because daily water arrives from its own endpoint.
 */
const STANDARD_NUTRIENT_FIELDS: readonly StandardNutrientField[] = [
  { code: "energy", keys: ["calories", "energy"], unit: "kcal" },
  { code: "protein", keys: ["protein"], unit: "g" },
  { code: "carbohydrates", keys: ["carbs", "carbohydrates"], unit: "g" },
  { code: "fat", keys: ["fat"], unit: "g" },
  { code: "saturated_fat", keys: ["saturated_fat"], unit: "g" },
  { code: "polyunsaturated_fat", keys: ["polyunsaturated_fat"], unit: "g" },
  { code: "monounsaturated_fat", keys: ["monounsaturated_fat"], unit: "g" },
  { code: "trans_fat", keys: ["trans_fat"], unit: "g" },
  { code: "fiber", keys: ["dietary_fiber", "fiber"], unit: "g" },
  { code: "sugar", keys: ["sugars", "sugar"], unit: "g" },
  { code: "cholesterol", keys: ["cholesterol"], unit: "mg" },
  { code: "sodium", keys: ["sodium"], unit: "mg" },
  { code: "potassium", keys: ["potassium"], unit: "mg" },
  { code: "calcium", keys: ["calcium"], unit: "mg" },
  { code: "iron", keys: ["iron"], unit: "mg" },
  { code: "vitamin_a", keys: ["vitamin_a"], unit: "ug" },
  { code: "vitamin_c", keys: ["vitamin_c"], unit: "mg" },
  { code: "caffeine", keys: ["caffeine_mg"], unit: "mg" },
  { code: "alcohol", keys: ["alcohol_g"], unit: "g" },
];

const sparkyFoodRowSchema = z
  .object({
    id: z.unknown(),
    entry_date: z.unknown(),
    entry_time: z.unknown().optional(),
    meal_type: z.unknown().optional(),
    food_name: z.unknown().optional(),
    quantity: z.unknown().optional(),
    serving_size: z.unknown().optional(),
    custom_nutrients: z.unknown().optional(),
  })
  .passthrough();

export interface ParsedFoodEntriesResult {
  /** Valid, scaled meal entries ready for `writeMeals`. */
  entries: MealWriteEntry[];
  /**
   * All `sf:<id>` externalIds observed in the response (including rows skipped
   * for an unreadable date, time or serving_size) so a stored entry is not
   * falsely treated as deleted upstream.
   */
  seenExternalIds: Set<string>;
  /** A row had no readable id: it may be any stored meal, so none is missing. */
  unidentifiedRow: boolean;
  /** Rows skipped because `serving_size` was missing/<=0 or `quantity` invalid. */
  skippedInvalidServing: number;
  /** Rows skipped because of missing id, invalid date, or malformed time. */
  skippedInvalidRow: number;
}

/**
 * Parse and map the raw JSON payload of
 * `GET /api/food-entries/range/{from}/{to}`.
 *
 * Refuses non-array payloads and payloads containing non-object items (throws
 * `SparkyFitnessApiError` with kind `invalid_payload`). Also refuses a
 * non-empty array in which every single row fails structural validation (id +
 * entry_date), so a breaking upstream rename never looks like "all meals
 * deleted".
 */
export function parseFoodEntriesResponse(
  payload: unknown,
  timezone: string,
  customUnits: CustomNutrientUnits = new Map(),
): ParsedFoodEntriesResult {
  if (!Array.isArray(payload)) {
    throw new SparkyFitnessApiError(
      "SparkyFitness food entries payload is not an array",
      null,
      "invalid_payload",
    );
  }

  const entries: MealWriteEntry[] = [];
  const seenExternalIds = new Set<string>();
  let unidentifiedRow = false;
  let skippedInvalidServing = 0;
  let skippedInvalidRow = 0;

  for (const item of payload) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new SparkyFitnessApiError(
        "SparkyFitness food entries array contains a non-object element",
        null,
        "invalid_payload",
      );
    }
    const parsed = sparkyFoodRowSchema.safeParse(item);
    if (!parsed.success) {
      unidentifiedRow = true;
      skippedInvalidRow += 1;
      continue;
    }
    const row = parsed.data;
    const id = normaliseEntryId(row.id);
    const date = parseEntryDate(row.entry_date);
    if (!id) {
      unidentifiedRow = true;
      skippedInvalidRow += 1;
      continue;
    }

    // Seen before anything else can skip the row: an unreadable date, time or
    // serving size is not a deletion upstream.
    const externalId = sparkyExternalId(id);
    seenExternalIds.add(externalId);
    if (!date) {
      skippedInvalidRow += 1;
      continue;
    }

    let time: { hour: number; minute: number; second: number } | null = null;
    if (
      row.entry_time !== null &&
      row.entry_time !== undefined &&
      !(typeof row.entry_time === "string" && row.entry_time.trim() === "")
    ) {
      time = parseEntryTime(row.entry_time);
      if (!time) {
        skippedInvalidRow += 1;
        continue;
      }
    }

    const servingSize = toFiniteNumber(row.serving_size);
    const quantity = toFiniteNumber(row.quantity);
    if (
      servingSize === null ||
      servingSize <= 0 ||
      quantity === null ||
      quantity < 0
    ) {
      skippedInvalidServing += 1;
      continue;
    }

    const scale = quantity / servingSize;
    const nutrients = ownRecord<MealNutrientAmount>();
    const rawRecord = row as Record<string, unknown>;

    for (const field of STANDARD_NUTRIENT_FIELDS) {
      let rawVal: number | null = null;
      for (const key of field.keys) {
        const candidate = ownValue(rawRecord, key);
        if (candidate !== undefined && candidate !== null) {
          rawVal = toFiniteNumber(candidate);
          break;
        }
      }
      if (rawVal === null || rawVal <= 0) continue;
      const canonical = toCanonicalNutrientAmount(
        field.code,
        rawVal * scale,
        field.unit,
      );
      if (canonical === null || !Number.isFinite(canonical) || canonical <= 0) {
        continue;
      }
      const rounded = importValue(canonical, 3);
      if (rounded <= 0) continue;
      nutrients[field.code] = {
        amount: rounded,
        unit: NUTRIENT_CATALOG[field.code].unit,
      };
    }

    appendCustomNutrients(row.custom_nutrients, scale, customUnits, nutrients);

    const name =
      typeof row.food_name === "string" && row.food_name.trim().length > 0
        ? row.food_name.trim()
        : null;

    entries.push({
      externalId,
      occurredAt: resolveSparkyOccurredAt(date, time, timezone),
      endedAt: null,
      name,
      mealType: normaliseMealType(row.meal_type),
      nutrients,
      sourceApp: null,
    });
  }

  // If the server returned rows and every single one lacked a valid id or date,
  // treat it as a schema change rather than a valid empty window.
  if (payload.length > 0 && skippedInvalidRow === payload.length) {
    throw new SparkyFitnessApiError(
      "SparkyFitness food entries payload had no structurally valid rows",
      null,
      "invalid_payload",
    );
  }

  return {
    entries,
    seenExternalIds,
    unidentifiedRow,
    skippedInvalidServing,
    skippedInvalidRow,
  };
}

// ── Water intake parsing ─────────────────────────────────────────────

const WATER_VALUE_KEYS = [
  "water_ml",
  "water_intake_ml",
  "total_water_ml",
  "total_ml",
  "amount_ml",
  "water_intake",
  "ml",
  "amount",
  "value",
] as const;

const sparkyWaterSchema = z
  .object({
    unit: z.unknown().optional(),
  })
  .passthrough();

/**
 * Parse `GET /api/v2/measurements/water-intake/{date}` into millilitres.
 *
 * `null` means no water was logged (0 ml). Any non-object payload, missing
 * water key, negative value, or unknown unit throws `SparkyFitnessApiError`
 * with kind `invalid_payload` so a malformed response never deletes stored water.
 */
export function parseWaterIntakeResponse(payload: unknown): number {
  if (payload === null) return 0;
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new SparkyFitnessApiError(
      "SparkyFitness water payload is malformed",
      null,
      "invalid_payload",
    );
  }
  const parsed = sparkyWaterSchema.safeParse(payload);
  if (!parsed.success) {
    throw new SparkyFitnessApiError(
      "SparkyFitness water payload is malformed",
      null,
      "invalid_payload",
    );
  }

  const record = parsed.data as Record<string, unknown>;
  let matchedKey: string | null = null;
  let matchedRaw: unknown;
  for (const key of WATER_VALUE_KEYS) {
    if (Object.hasOwn(record, key)) {
      matchedKey = key;
      matchedRaw = ownValue(record, key);
      break;
    }
  }
  if (matchedKey === null) {
    throw new SparkyFitnessApiError(
      "SparkyFitness water payload missing known amount field",
      null,
      "invalid_payload",
    );
  }
  if (matchedRaw === null) return 0;

  const numeric = toFiniteNumber(matchedRaw);
  if (numeric === null || numeric < 0) {
    throw new SparkyFitnessApiError(
      "SparkyFitness water payload has invalid amount",
      null,
      "invalid_payload",
    );
  }
  if (numeric === 0) return 0;

  // Endpoint contract is ml; if an explicit `unit` rides alongside, honour it
  // via the catalog converter and refuse an unknown unit.
  let unit: NutrientInputUnitCode = "ml";
  if (typeof record.unit === "string" && record.unit.trim().length > 0) {
    const parsedUnit = parseNutrientInputUnit(record.unit);
    if (!parsedUnit) {
      throw new SparkyFitnessApiError(
        "SparkyFitness water payload has unsupported unit",
        null,
        "invalid_payload",
      );
    }
    unit = parsedUnit;
  }

  const ml = toCanonicalNutrientAmount("water", numeric, unit);
  if (ml === null || !Number.isFinite(ml) || ml < 0) {
    throw new SparkyFitnessApiError(
      "SparkyFitness water payload unit is incompatible with water",
      null,
      "invalid_payload",
    );
  }
  return importValue(ml, 3);
}

// ── Outbound HTTP transport ──────────────────────────────────────────

async function sparkyGet(
  conn: SparkyFitnessConnection,
  path: string,
  timeoutMs: number = SPARKYFITNESS_TIMEOUT_MS,
): Promise<unknown> {
  const target = evaluateSparkyFitnessUrl(
    conn.baseUrl,
    configuredSparkyFitnessPrivateOrigins(),
  );
  if (!target.allowed || !target.baseUrl || !target.origin) {
    throw new SparkyFitnessPolicyError(
      target.reasonCode ?? "private_origin_not_approved",
    );
  }

  const url = `${target.baseUrl}${path}`;

  let res: Response;
  try {
    res = await safeFetch(
      url,
      {
        method: "GET",
        headers: {
          Accept: "application/json",
          "X-API-Key": conn.apiKey,
        },
      },
      {
        requirePublicHost: !target.privateOriginApproved,
        ...(target.privateOriginApproved
          ? { operatorApprovedPrivateOrigin: target.origin }
          : {}),
        timeoutMs,
      },
    );
  } catch (error) {
    if (error instanceof SafeFetchError && error.kind === "private_host") {
      throw new SparkyFitnessPolicyError("private_origin_not_approved");
    }
    throw error;
  }

  if (res.status < 200 || res.status >= 300) {
    throw new SparkyFitnessApiError(
      `SparkyFitness responded ${res.status}`,
      res.status,
      "http",
    );
  }

  const read = await readBodyCapped(res, SPARKYFITNESS_MAX_BODY_BYTES);
  if (!read.ok) {
    throw new SparkyFitnessApiError(
      "SparkyFitness returned an oversized body",
      null,
      "oversized",
    );
  }

  try {
    return JSON.parse(read.text) as unknown;
  } catch {
    throw new SparkyFitnessApiError(
      "SparkyFitness returned a non-JSON body",
      null,
      "invalid_json",
    );
  }
}

/**
 * Fetch and parse food entries for `[fromDate, toDate]` (`YYYY-MM-DD`).
 */
export async function fetchFoodEntriesRange(
  conn: SparkyFitnessConnection,
  fromDate: string,
  toDate: string,
  timezone: string,
  timeoutMs?: number,
  customUnits?: CustomNutrientUnits,
): Promise<ParsedFoodEntriesResult> {
  const payload = await sparkyGet(
    conn,
    `/api/food-entries/range/${encodeURIComponent(fromDate)}/${encodeURIComponent(toDate)}`,
    timeoutMs,
  );
  return parseFoodEntriesResponse(payload, timezone, customUnits);
}

/**
 * Fetch the units of the account's custom nutrients. An older server without
 * the list (404) yields none, so those nutrients stay out.
 */
export async function fetchCustomNutrientUnits(
  conn: SparkyFitnessConnection,
  timeoutMs?: number,
): Promise<CustomNutrientUnits> {
  let payload: unknown;
  try {
    payload = await sparkyGet(conn, "/api/custom-nutrients", timeoutMs);
  } catch (error) {
    if (error instanceof SparkyFitnessApiError && error.status === 404) {
      return new Map();
    }
    throw error;
  }
  const units = readCustomNutrientUnits(payload);
  if (!units) {
    throw new SparkyFitnessApiError(
      "SparkyFitness custom nutrients payload is not an array",
      null,
      "invalid_payload",
    );
  }
  return units;
}

/**
 * Fetch and parse one day's water intake in ml. Returns `null` on HTTP 404
 * (so a missing day or older server without v2 water does not delete stored
 * water or abort the meal sync); every other error throws.
 */
export async function fetchWaterIntakeDay(
  conn: SparkyFitnessConnection,
  date: string,
  timeoutMs?: number,
): Promise<number | null> {
  try {
    const payload = await sparkyGet(
      conn,
      `/api/v2/measurements/water-intake/${encodeURIComponent(date)}`,
      timeoutMs,
    );
    return parseWaterIntakeResponse(payload);
  } catch (error) {
    if (error instanceof SparkyFitnessApiError && error.status === 404) {
      return null;
    }
    throw error;
  }
}

/**
 * Lightweight connectivity and key check: pulls a single day's food entries
 * range and validates that the response is a valid SparkyFitness array.
 */
export async function probeSparkyFitness(
  conn: SparkyFitnessConnection,
  dayKey: string,
  timezone: string = DEFAULT_TIMEZONE,
  timeoutMs?: number,
): Promise<void> {
  await fetchFoodEntriesRange(conn, dayKey, dayKey, timezone, timeoutMs);
}
