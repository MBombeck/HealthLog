/**
 * `POST /api/import` — import user data (JSON format matching the export
 * structure). The route authenticates, meters and parses the file; the
 * schema and the writers live in `src/lib/import/json/`. The app's own full backup and JSON
 * export are read in their own terms first (`normalizeJsonImportFile`).
 */
import { apiHandler, requireAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import {
  apiError,
  apiSuccess,
  apiValidationError,
  getClientIp,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import {
  checkImportRateLimit,
  importRateLimitMessage,
} from "@/lib/import/import-rate-limit";
import { NextRequest } from "next/server";

import { droppedLinkKeysForWire } from "@/lib/mood/tag-links";
import { normalizeJsonImportFile } from "@/lib/import/json/normalize";
import { runJsonImport } from "@/lib/import/json/run";
import { RecordImportRefusal } from "@/lib/import/record-import-report";
import {
  JSON_IMPORT_MAX_BYTES,
  jsonImportSchema,
} from "@/lib/import/json/schema";
import { JSON_IMPORT_MAX_ROWS } from "@/lib/import/json/limits";

export const POST = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "import.upload" } });

  // Import writes have a higher blast radius than the read-only export, so
  // the shared import bucket is tighter than the export one by default.
  const rl = await checkImportRateLimit(user.id);
  if (!rl.allowed) {
    return apiError(importRateLimitMessage(rl.limit), 429);
  }

  const { data: body, error: jsonError } = await safeJson(request, {
    maxBytes: JSON_IMPORT_MAX_BYTES,
  });

  if (jsonError) return jsonError;
  const normalized = normalizeJsonImportFile(body);
  const parsed = jsonImportSchema.safeParse(normalized.file);
  if (!parsed.success) {
    return apiValidationError(
      parsed.error.issues[0]?.message ?? "Invalid import payload",
      sanitiseZodIssues(parsed.error.issues),
      422,
    );
  }
  // The night ratings arrive as measurements and count against their limit.
  const measurementRows =
    (parsed.data.measurements?.length ?? 0) + normalized.sleepRatings.length;
  if (measurementRows > JSON_IMPORT_MAX_ROWS) {
    return apiError("Too many measurements in one file", 422, {
      errorCode: "import.rows.too_many",
    });
  }

  let outcome: Awaited<ReturnType<typeof runJsonImport>>;
  try {
    outcome = await runJsonImport({
      userId: user.id,
      measurements: parsed.data.measurements,
      sleepRatings: normalized.sleepRatings,
      moodEntries: parsed.data.moodEntries,
      customMoodTagCategories: parsed.data.customMoodTagCategories,
      customMoodTags: parsed.data.customMoodTags,
      ipAddress: getClientIp(request),
    });
  } catch (err) {
    // The file's own mood tags would take the account past the import
    // ceiling; nothing was written.
    if (err instanceof RecordImportRefusal) {
      return apiError("Too many custom mood tags for this account", 422, {
        errorCode: err.errorCode,
      });
    }
    throw err;
  }
  const {
    stats: written,
    writeFailed,
    droppedLinkKeys,
    keptMoodTagKeys,
    keptMoodCategoryKeys,
  } = outcome;
  const stats = {
    ...written,
    skipped: written.skipped + normalized.skipped,
    // The mood links the account could not resolve, by key, only when there
    // are any: "imported" alone told the person their tags had landed.
    ...droppedLinkKeysForWire(droppedLinkKeys),
    // The account's own tags and groups the file names differently: kept as
    // they are, and said so, only when there are any.
    ...(keptMoodTagKeys.length > 0 ? { keptMoodTagKeys } : {}),
    ...(keptMoodCategoryKeys.length > 0 ? { keptMoodCategoryKeys } : {}),
  };

  if (writeFailed) {
    return apiError("Import write failed", 503, {
      errorCode: "import.write_failed",
      retryable: true,
      stats,
    });
  }

  return apiSuccess(stats);
});
