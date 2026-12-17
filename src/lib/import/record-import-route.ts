/**
 * The request side the two CSV record imports share (#1215): owner-only auth,
 * the module gate, the rate buckets, the query parse, the content type and
 * the streamed body with its byte cap. Each route supplies its schema and its
 * importer; what a row becomes lives in `labs-csv.ts` / `medications-csv.ts`.
 *
 * Buckets: a dry run spends `import-preview:<id>` (30 an hour), because the
 * mapping screen re-checks the file whenever a column choice changes; the
 * real import spends the `import:<id>` bucket it shares with the
 * other buffered imports: the measurements CSV, the JSON import and the dose
 * history import. The staged file uploads (Apple Health, Health Connect, FIT,
 * Gadgetbridge, FHIR Bundle) spend their own per-kind bucket instead
 * (`src/lib/import/staged-upload.ts`).
 */
import type { NextRequest } from "next/server";
import type { z } from "zod/v4";

import { requireAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { readBodyBytesCapped } from "@/lib/http/read-capped";
import { CsvTooLargeError } from "@/lib/import/csv-stream";
import { RecordImportRefusal } from "@/lib/import/record-import-report";
import {
  checkImportRateLimit,
  importRateLimitMessage,
} from "@/lib/import/import-rate-limit";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import type { ModuleKey } from "@/lib/modules/registry";
import { checkRateLimit } from "@/lib/rate-limit";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import type { RecordImportResult } from "@/lib/validations/record-import";

export const RECORD_IMPORT_MAX_BYTES = 16 * 1024 * 1024;

const PREVIEW_PER_HOUR = 30;
const HOUR_MS = 60 * 60 * 1000;

/** Room for a form's own fields beside the file it carries. */
const FORM_FIELDS_MAX_BYTES = 64 * 1024;

/**
 * The file, streamed as the raw body (`text/csv`), or, for an import with
 * `form` fields, the `file` field of a `multipart/form-data` body with those
 * fields beside it, read whole under the same cap.
 */
async function readImportBody<F extends z.ZodType>(
  request: NextRequest,
  form: F | undefined,
): Promise<
  | { stream: ReadableStream<Uint8Array>; fields: z.infer<F> | undefined }
  | { refused: Response }
> {
  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  const tooLarge = () => ({
    refused: apiError("CSV exceeds the 16 MB limit", 413, {
      errorCode: "import.csv.too_large",
    }),
  });
  const empty = () => ({
    refused: apiError("The CSV file is empty", 422, {
      errorCode: "import.csv.empty",
    }),
  });
  if (!form) {
    if (
      !contentType.includes("text/csv") &&
      !contentType.includes("text/plain")
    ) {
      return {
        refused: apiError("Content-Type must be text/csv", 415, {
          errorCode: "import.csv.content_type",
        }),
      };
    }
    const declared = Number(request.headers.get("content-length") ?? "0");
    if (Number.isFinite(declared) && declared > RECORD_IMPORT_MAX_BYTES) {
      return tooLarge();
    }
    if (!request.body) return empty();
    return { stream: request.body, fields: undefined };
  }

  if (!contentType.includes("multipart/form-data")) {
    return {
      refused: apiError("Content-Type must be multipart/form-data", 415, {
        errorCode: "import.csv.content_type",
      }),
    };
  }
  const read = await readBodyBytesCapped(
    request,
    RECORD_IMPORT_MAX_BYTES + FORM_FIELDS_MAX_BYTES,
  );
  if (!read.ok) return tooLarge();
  let body: FormData;
  try {
    body = await new Response(
      new Blob([read.bytes as Uint8Array<ArrayBuffer>]),
      {
        headers: { "content-type": contentType },
      },
    ).formData();
  } catch {
    return {
      refused: apiError("Invalid multipart body", 400),
    };
  }
  const file = body.get("file");
  if (!(file instanceof Blob) || file.size === 0) return empty();
  if (file.size > RECORD_IMPORT_MAX_BYTES) return tooLarge();
  const parsed = form.safeParse(
    Object.fromEntries(
      [...body.entries()]
        .filter(([key]) => key !== "file")
        .map(([key, value]) => [key, typeof value === "string" ? value : ""]),
    ),
  );
  if (!parsed.success) {
    return {
      refused: returnAllZodIssues(parsed.error, 422, undefined, form),
    };
  }
  return { stream: file.stream(), fields: parsed.data };
}

export async function handleRecordImport<
  S extends z.ZodType<{ dryRun: boolean }>,
  F extends z.ZodType<object> = z.ZodType<object>,
>(
  request: NextRequest,
  opts: {
    kind: RecordImportResult["kind"];
    /** The module the import writes to; none for the core measurements. */
    module?: ModuleKey;
    schema: S;
    /**
     * Fields read from a `multipart/form-data` body beside its `file`, for
     * what must not ride in the address (the person's own words). Without
     * it the body is the raw CSV.
     */
    form?: F;
    run: (args: {
      userId: string;
      tz: string;
      stream: ReadableStream<Uint8Array>;
      maxBytes: number;
      query: z.infer<S> & z.infer<F>;
      onWritten: (rows: number) => void;
    }) => Promise<RecordImportResult>;
  },
): Promise<Response> {
  const { user } = await requireAuth();
  const action = `import.${opts.kind}.csv`;
  annotate({ action: { name: action } });

  if (opts.module) {
    const gate = await requireModuleEnabled(user.id, opts.module);
    if (!gate.enabled) return gate.response;
  }

  const parsed = opts.schema.safeParse(
    Object.fromEntries(new URL(request.url).searchParams),
  );
  if (!parsed.success) {
    return returnAllZodIssues(parsed.error, 422, undefined, opts.schema);
  }
  const query = parsed.data;

  const rl = query.dryRun
    ? {
        ...(await checkRateLimit(
          `import-preview:${user.id}`,
          PREVIEW_PER_HOUR,
          HOUR_MS,
        )),
        limit: PREVIEW_PER_HOUR,
      }
    : await checkImportRateLimit(user.id);
  if (!rl.allowed) {
    return apiError(
      query.dryRun
        ? `Maximum ${rl.limit} checks per hour`
        : importRateLimitMessage(rl.limit),
      429,
      { errorCode: "import.rate_limited" },
    );
  }

  const body = await readImportBody(request, opts.form);
  if ("refused" in body) return body.refused;

  const tz = await resolveUserTimezone(user.id);
  let result: RecordImportResult | null = null;
  let written = 0;
  try {
    result = await opts.run({
      userId: user.id,
      tz,
      stream: body.stream,
      maxBytes: RECORD_IMPORT_MAX_BYTES,
      query: { ...query, ...body.fields } as z.infer<S> & z.infer<F>,
      onWritten: (rows) => {
        written += rows;
      },
    });
  } catch (err) {
    if (err instanceof RecordImportRefusal) {
      return apiError("The file cannot be imported", 422, {
        errorCode: err.errorCode,
      });
    }
    if (err instanceof CsvTooLargeError) {
      return apiError("CSV exceeds the 16 MB limit", 413, {
        errorCode: "import.csv.too_large",
      });
    }
    throw err;
  } finally {
    // The audit row is written whatever happened: an import cut off part way
    // (the client went away, a proxy timed out, the cap was hit after some
    // chunks) has already written rows, and the trail says how many. A
    // failing audit write is noted on the wide event and never replaces the
    // import's own answer or error: a throw from `finally` would discard
    // both, and the rows are written either way.
    if (
      !query.dryRun &&
      ((result !== null && result.rows > 0) || written > 0)
    ) {
      try {
        await auditLog(action, {
          userId: user.id,
          ipAddress: getClientIp(request),
          details:
            result !== null
              ? {
                  rows: result.rows,
                  inserted: result.inserted,
                  duplicates: result.duplicates,
                  failed: result.failed,
                  partial: false,
                  written,
                }
              : { partial: true, written },
        });
      } catch {
        annotate({ meta: { import_audit_failed: true } });
      }
    }
  }
  if (result.rows === 0) {
    return apiError("The CSV file has no data rows", 422, {
      errorCode: "import.csv.empty",
    });
  }
  annotate({
    meta: {
      import_dry_run: query.dryRun,
      import_rows: result.rows,
      import_inserted: result.inserted,
      import_duplicates: result.duplicates,
      import_failed: result.failed,
    },
  });
  return apiSuccess(result);
}
