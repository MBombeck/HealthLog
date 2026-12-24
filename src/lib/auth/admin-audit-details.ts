/**
 * What the instance's admin sees of an audit row's `details`.
 *
 * The rows are written for the person whose record it is: their activity feed
 * says what an edit replaced and what a deletion took, so `details` holds
 * values (a lab result, an allergy, a dose). An admin administers accounts and
 * has no view of anybody's record, so for every action outside the
 * administrative ones the admin log keeps which row, which fields and how
 * many, and drops the rest. Closed by default: a new action or a new key is
 * left out until it is named here.
 */
import { likeLiteral } from "@/lib/db-like";

/** Actions about accounts, access and the instance: shown whole. */
export const ADMIN_READABLE_ACTION_PREFIXES = [
  "admin.",
  "auth.",
  "consent.",
  "devices.",
  "integration.",
  "integrations.",
  "managed_profile.",
  "mcp.connections.",
  "mcp.oauth.",
  "mcp.tokens.",
  "notification.",
  "offhost.",
  "recovery.",
  "sharing.",
  "system.",
  "tokens.",
  "user.account.",
  "user.data.",
  "user.export.",
] as const;

/** Keys that never hold a value of the record, beside ids and counts. */
const NEUTRAL_KEYS: ReadonlySet<string> = new Set([
  "destroyedModel",
  "errorCode",
  "format",
  "source",
]);

/** Families whose field names alone would say something about the person. */
const FIELD_NAMES_WITHHELD = ["cycle.", "mental-health."] as const;

/** Families whose counts are the record's: how many seizures an entry holds. */
const COUNTS_WITHHELD = ["seizures."] as const;

function isReadable(action: string): boolean {
  return ADMIN_READABLE_ACTION_PREFIXES.some((p) => action.startsWith(p));
}

function keeps(action: string, key: string, value: unknown): boolean {
  if (key === "id" || key.endsWith("Id")) return typeof value === "string";
  if (key === "count" || key.endsWith("Count")) {
    return (
      typeof value === "number" &&
      !COUNTS_WITHHELD.some((p) => action.startsWith(p))
    );
  }
  if (key === "fields") {
    return !FIELD_NAMES_WITHHELD.some((p) => action.startsWith(p));
  }
  // Paths and codes of a refused request, stored with their values stripped.
  if (key === "issues") return action.endsWith(".validation-failed");
  return NEUTRAL_KEYS.has(key);
}

/** `details` as the admin log shows it, or null when nothing of it may show. */
export function adminAuditDetails(
  action: string,
  details: string | null,
): string | null {
  if (details === null || isReadable(action)) return details;
  let parsed: unknown;
  try {
    parsed = JSON.parse(details);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }
  const kept = Object.entries(parsed).filter(([key, value]) =>
    keeps(action, key, value),
  );
  return kept.length === 0 ? null : JSON.stringify(Object.fromEntries(kept));
}

/**
 * The admin log's `target` filter. A substring of any text the log shows
 * whole; elsewhere a whole id only, because "how many rows contain this word"
 * answers what the projection above leaves out.
 */
export function adminAuditTargetWhere(target: string) {
  const literal = likeLiteral(target);
  const quoted = likeLiteral(JSON.stringify(target));
  return {
    OR: [
      {
        details: { contains: literal },
        OR: ADMIN_READABLE_ACTION_PREFIXES.map((prefix) => ({
          action: { startsWith: prefix },
        })),
      },
      { details: { contains: `Id":${quoted}` } },
      { details: { contains: `"id":${quoted}` } },
    ],
  };
}
