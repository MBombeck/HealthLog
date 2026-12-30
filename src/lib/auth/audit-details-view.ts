/**
 * What the admin's audit log shows of a row's `details`.
 *
 * Two things a stored row may hold are not the admin's to read from here:
 *
 *   - What a record says. A change files the value it replaced (`previous`), a
 *     hard delete the label of what it destroyed, some entries a name, a dose
 *     or a figure of their own. Health data reaches an admin through the
 *     database, not through the app (`docs/security/data-classification.md`).
 *     So a row about a record shows only what is known to be harmless: ids,
 *     instants, counts and the keys listed here. Everything else is withheld,
 *     a key nobody has thought about included.
 *   - The name of the account the row is about. Rows name it by id; the name
 *     is looked up when the row is read, so it goes with the account. Older
 *     rows carry it and lose it here the same way.
 *
 * `audit-details-view-guard.test.ts` holds every key a writer files today
 * against these lists.
 */
import { likeLiteral } from "@/lib/db-like";
import {
  isHealthClassificationKey,
  isHealthStateCodeKey,
} from "@/lib/observability/redact-payload";
import { ownRecord } from "@/lib/own-key";

const WITHHELD = "[withheld]";

/**
 * Actions about the server, its accounts and their access. Their details are
 * the operator's own business and are shown, bar the classifications.
 */
const OPERATOR_ACTIONS: readonly string[] = [
  "admin.",
  "auth.",
  "codex.",
  "consent.",
  "devices.",
  "documents.folders.",
  "documents.sources.",
  "export.",
  "integration.",
  "integrations.parked",
  "integrations.reauth_required",
  "integrations.resumed",
  "managed_profile.",
  "mcp.connections.",
  "mcp.oauth.",
  "mcp.tokens.",
  "notification.",
  "offhost.",
  "recovery.",
  "settings.",
  "share-link.",
  "sharing.",
  "system.",
  "tokens.",
  "user.account.",
  "user.data.",
  "user.export.",
];

/** Families whose field names alone would say something about the person. */
const FIELD_NAMES_WITHHELD = ["cycle.", "mental-health."] as const;

/** Keys of a row about a record that say how it came about, not what it says. */
const PLAIN_KEYS: ReadonlySet<string> = new Set([
  "action",
  "chainProviderType",
  "change",
  "changed",
  "client",
  "completed",
  "contentType",
  "created",
  "credentialExpired",
  "credentialsChanged",
  "destroyedModel",
  "enabled",
  "enqueued",
  "existed",
  "failureKind",
  "field",
  "fields",
  "format",
  "httpStatus",
  "inputMode",
  "issues",
  "jobCreated",
  "locale",
  "method",
  "mime",
  "minted",
  "mode",
  "model",
  "origin",
  "outcome",
  "partial",
  "privacyMode",
  "privateOrigin",
  "promptVersion",
  "provider",
  "providerType",
  "purge",
  "purpose",
  "qrCode",
  "reason",
  "region",
  "replaced",
  "revived",
  "scoped",
  "serialNumber",
  "signer",
  "slot",
  "source",
  "sourceSystem",
  "tokenPrefix",
  "uploadSha256",
  "valueRange",
  "via",
]);

/** Keys that hold how many rows an action touched. Shown as numbers only. */
const COUNT_KEYS: ReadonlySet<string> = new Set([
  "aliasesRemembered",
  "alreadyTaken",
  "answerLength",
  "approved",
  "conditions",
  "converted",
  "count",
  "deleted",
  "deletedDays",
  "dosesUnlinked",
  "droppedPlaceholders",
  "duplicates",
  "enriched",
  "eventsDeleted",
  "eventsTombstoned",
  "facts",
  "failed",
  "height",
  "hidden",
  "imported",
  "inserted",
  "personalRecordsRemoved",
  "priorMessages",
  "processed",
  "queued",
  "readingRows",
  "reconvertedReadings",
  "recorded",
  "records",
  "refused",
  "rejected",
  "requested",
  "restampedReadings",
  "restored",
  "revoked",
  "revokedTokens",
  "rows",
  "rowsRead",
  "size",
  "skipped",
  "skippedByReason",
  "steps",
  "succeeded",
  "tokens",
  "tokensUsed",
  "tombstoned",
  "total",
  "turnIndex",
  "updated",
  "uploadBytes",
  "width",
  "written",
]);

const INSTANT = /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/;
const OPAQUE_ID = /^[\w:.-]{1,128}$/;

type Details = Record<string, unknown>;

function parse(details: string | null): Details | null {
  if (!details) return null;
  try {
    const parsed: unknown = JSON.parse(details);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Details)
      : null;
  } catch {
    return null;
  }
}

/** The account a row is about, when it names one by id. */
export function auditSubjectId(details: string | null): string | null {
  const parsed = parse(details);
  const id = parsed?.targetUserId ?? parsed?.ownerId;
  return typeof id === "string" ? id : null;
}

/** How a key of a row is shown, before its value is looked at. */
export function auditDetailKind(
  action: string,
  key: string,
): "plain" | "id" | "count" | "withheld" {
  if (OPERATOR_ACTIONS.some((prefix) => action.startsWith(prefix))) {
    return isHealthClassificationKey(key) || isHealthStateCodeKey(key)
      ? "withheld"
      : "plain";
  }
  // How many seizures an entry stands for is the entry, not a tally of rows.
  if (action.startsWith("seizures.") && /(?:^c|C)ount$/.test(key)) {
    return "withheld";
  }
  if (
    /^fields?$/.test(key) &&
    FIELD_NAMES_WITHHELD.some((prefix) => action.startsWith(prefix))
  ) {
    return "withheld";
  }
  // Paths and codes of a refused request, stored with their values stripped.
  if (key === "issues" && !action.endsWith(".validation-failed")) {
    return "withheld";
  }
  if (PLAIN_KEYS.has(key)) return "plain";
  if (/(?:^id|Ids?)$/.test(key)) return "id";
  return COUNT_KEYS.has(key) || key.endsWith("Count") ? "count" : "withheld";
}

function onlyNumbers(value: unknown): unknown {
  if (typeof value === "number") return value;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return WITHHELD;
  }
  const out = ownRecord<unknown>();
  for (const [key, entry] of Object.entries(value)) {
    out[key] = onlyNumbers(entry);
  }
  return out;
}

function shown(action: string, key: string, value: unknown): unknown {
  if (value === null) return null;
  if (typeof value === "string" && INSTANT.test(value)) return value;
  switch (auditDetailKind(action, key)) {
    case "plain":
      return value;
    case "id":
      return [value]
        .flat()
        .every((id) => typeof id === "string" && OPAQUE_ID.test(id))
        ? value
        : WITHHELD;
    case "count":
      return onlyNumbers(value);
    case "withheld":
      return WITHHELD;
  }
}

export function presentAuditDetails(
  action: string,
  details: string | null,
  usernameById: ReadonlyMap<string, string>,
): string | null {
  if (!details) return details;
  const parsed = parse(details);
  // Every writer files an object; anything else has no key to judge it by.
  if (!parsed) return WITHHELD;
  const out = ownRecord<unknown>();
  for (const [key, value] of Object.entries(parsed)) {
    if (key === "previous" || key === "username" || key === "ownerUsername") {
      continue;
    }
    out[key] = shown(action, key, value);
  }
  const username = usernameById.get(auditSubjectId(details) ?? "");
  if (username) out.username = username;
  return JSON.stringify(out);
}

/**
 * The admin log's `target` filter. A substring of the text the log shows for
 * the operator's own rows; elsewhere a whole id only, because "how many rows
 * contain this word" answers what the view above withholds.
 */
export function auditTargetWhere(target: string) {
  const literal = likeLiteral(target);
  const quoted = likeLiteral(JSON.stringify(target));
  return {
    OR: [
      {
        details: { contains: literal },
        OR: OPERATOR_ACTIONS.map((prefix) => ({
          action: { startsWith: prefix },
        })),
      },
      { details: { contains: `Id":${quoted}` } },
      { details: { contains: `"id":${quoted}` } },
    ],
  };
}
