/**
 * POST /api/export/health-record — the doctor-handover artefact.
 *
 * One entry point producing one of three formats from one aggregated payload,
 * driven by a strict Zod selection:
 *   - `pdf`     → `application/pdf`
 *   - `fhir`    → `application/fhir+json` (HL7 FHIR R4 document Bundle)
 *   - `package` → `application/zip` (PDF + Bundle + README)
 *
 * Auth: cookie session OR Bearer token, resolved through `requireRecordAuth`
 *   at MANAGE — the report is reachable on a record the caller manages.
 * Rate-limit: shared `export:<actorId>` bucket (10/h).
 * Audit: `health-record.export` — format, window, and the chosen leaf ids,
 *   never the values behind them.
 *
 * The `selection` field is required and carries the leaf inclusion list. An
 * unknown leaf id is a 422 that names it; the old grouped `sections` shape is
 * a 422 too, because accepting it would mean choosing a scope the caller did
 * not express. The rendering itself lives in
 * `src/lib/export/health-record-artefacts.ts`; this route keeps the HTTP
 * concerns.
 */
import { NextRequest, NextResponse } from "next/server";

import {
  apiHandler,
  assertRecentCookieProof,
  requireRecordAuth,
} from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { apiError, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { checkRateLimit } from "@/lib/rate-limit";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { prisma, toJson } from "@/lib/db";
import {
  INSURANCE_IDENTITY_SELECT,
  readInsuranceIdentity,
} from "@/lib/profile/insurance-identity";
import { toAllergyDTO, toFamilyHistoryEntryDTO } from "@/lib/records/dto";
import {
  collectDoctorReportData,
  normaliseDateRange,
  sanitisePracticeName,
} from "@/lib/doctor-report-data";
import { isOwnVisit } from "@/lib/doctor-report/visit-questions";
import { GERMAN_ATC_DEFAULT_LOCALES } from "@/lib/fhir/build-bundle";
import {
  exportSelectionSchema,
  type ExportSelection,
} from "@/lib/validations/health-record-export";
import { rememberedLeaves } from "@/lib/report-selection/profile-shape";
import {
  selectionFromRequest,
  type ReportSelection,
} from "@/lib/report-selection/selection";
import {
  buildBundleJson,
  buildPackageZip,
  buildPdfBytes,
  type ArtefactInputs,
} from "@/lib/export/health-record-artefacts";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { resolveUserTimezone } from "@/lib/tz/resolver";

/**
 * Remember what the owner chose, so the panel opens carrying it next time.
 *
 * Called only once the requested artefact has actually been produced: a
 * generation that throws must not overwrite the remembered scope or a
 * half-typed practice name. `null` is a legitimate practice name — the user
 * cleared the line and the next cover should stay cleared. Both fields are
 * named explicitly rather than spread from the parsed body.
 */
async function rememberChoices(
  userId: string,
  practiceName: string | null,
  profile: {
    v: 2;
    leaves: string[];
    format: "pdf" | "fhir" | "package";
    rangeDays: number;
    includeCharts: boolean;
  },
) {
  await prisma.user.update({
    where: { id: userId },
    data: {
      lastReportPracticeName: practiceName,
      reportSelectionJson: toJson({
        ...profile,
        leaves: rememberedLeaves(profile.leaves),
      }),
    },
  });
}

/** What the report may carry: the chosen leaves and, when named, the visit. */
async function resolveScope(
  userId: string,
  input: ExportSelection,
): Promise<{ selection: ReportSelection } | { refusal: Response }> {
  const minted = selectionFromRequest(input.selection);
  if (!minted.ok) {
    annotate({ meta: { unknownLeaves: minted.error.unknownLeaves } });
    return {
      refusal: apiError(
        `Unknown selection leaf: ${minted.error.unknownLeaves.join(", ")}`,
        422,
        { errorCode: "export.selection.unknown_leaf" },
      ),
    };
  }
  const { selection } = minted;
  // A selection that admits nothing would render an empty report and still
  // spend a rate-limit slot on it. The panel disables its own submit button
  // in that state; a hand-built request has to be refused here, because this
  // route has no documents-only mode that would make an empty leaf list a
  // legitimate scope (the share-link route, which does, mints EMPTY itself).
  if (selection.leaves.length === 0) {
    annotate({ meta: { empty_selection: true } });
    return {
      refusal: apiError("Select at least one section to export", 422, {
        errorCode: "export.selection.empty",
      }),
    };
  }
  if (input.encounterId && !(await isOwnVisit(userId, input.encounterId))) {
    return {
      refusal: apiError("Visit not found", 422, {
        errorCode: "export.encounter.unknown",
      }),
    };
  }
  return { selection };
}

export const POST = apiHandler(async (request: NextRequest) => {
  // v1.37.0 — MANAGE: the doctor report is the one export an invited manager
  // reaches, because it renders a prepared artefact from a declared selection
  // rather than handing over the record whole.
  const auth = await requireRecordAuth("manage", "record");
  const { user, actor } = auth;
  // A whole-record artefact: a browser session must have signed in or
  // re-proved within five minutes, the gate every whole-record export takes.
  // The proof is the person at the keyboard, so it is the actor's session
  // that is asked, whether they export their own record or one they manage.
  // A token is its own proof here, as before: the shipped app calls this
  // route with its token and no elevation.
  if (auth.authMethod === "cookie") {
    await assertRecentCookieProof(actor, auth.session.id);
  }
  annotate({ action: { name: "export.health-record.build" } });

  // The whole doctor-report surface is the `doctorReport` module. Refuse with
  // a 403 `module.disabled` envelope when the account turned it off — even
  // with a valid Bearer token.
  const gate = await requireModuleEnabled(user.id, "doctorReport");
  if (!gate.enabled) return gate.response;

  // v1.37.0 — the shared export bucket keys on the ACTOR. A manager burns
  // their own hourly allowance rather than the owner's, and switching records
  // does not hand them a fresh one.
  const rl = await checkRateLimit(`export:${actor.id}`, 10, 60 * 60 * 1000);
  if (!rl.allowed) {
    return apiError("Maximum 10 exports per hour", 429);
  }

  // The selection payload is small and bounded. 64 KB is far above any
  // legitimate one while still rejecting a multi-megabyte body before it
  // reaches `JSON.parse`. A DoS ceiling, not a tight bound.
  const parsed = await parseJsonBody(request, exportSelectionSchema, {
    maxBytes: 64 * 1024,
  });
  if (!parsed.ok) return parsed.error;
  const input = parsed.data;

  const scope = await resolveScope(user.id, input);
  if ("refusal" in scope) return scope.refusal;
  const { selection } = scope;
  const { encounterId } = input;

  const userTz = await resolveUserTimezone(user.id);
  const range = normaliseDateRange(input.range, undefined, userTz);
  const practiceName = sanitisePracticeName(input.practiceName);
  const includeCharts = input.includeCharts ?? true;

  // The report's language: the explicit selection wins, then the request's
  // language as every other route resolves it (`resolveServerLocale`), with
  // the reader's stored language in it.
  const locale: Locale = await resolveServerLocale({
    request,
    userLocale: actor.locale ?? null,
    override: input.locale ?? null,
  });

  const germanAtc =
    input.germanAtc ??
    (GERMAN_ATC_DEFAULT_LOCALES as readonly string[]).includes(locale);

  const [data, userRow, allergyRows, familyHistoryRows] = await Promise.all([
    collectDoctorReportData(user.id, range, selection, {
      practiceName,
      encounterId,
    }),
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        ...INSURANCE_IDENTITY_SELECT,
        timeFormat: true,
        // Issue #922 — the exported PDF is spelled the way the person
        // who exported it reads dates, not the locale default.
        dateFormat: true,
      },
    }),
    // Structured records are always-available reference data (not
    // time-windowed), so they ride alongside the report rather than through
    // the aggregator. Owner-scoped, live rows only — and each read is gated
    // on its own leaf, so a deselected section is not loaded, not merely
    // dropped later.
    selection.has("ALLERGIES")
      ? prisma.allergy.findMany({
          where: { userId: user.id, deletedAt: null },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve([]),
    selection.has("FAMILY_HISTORY")
      ? prisma.familyHistoryEntry.findMany({
          where: { userId: user.id, deletedAt: null },
          orderBy: { createdAt: "desc" },
        })
      : Promise.resolve([]),
  ]);

  const fhirRecords = {
    allergies: allergyRows.map(toAllergyDTO),
    familyHistory: familyHistoryRows.map(toFamilyHistoryEntryDTO),
  };

  // The insurance number is encrypted at rest and is its own leaf. It is neither read nor
  // decrypted unless the insurance leaf was chosen. The decrypt is fail-soft:
  // a key-rotation gap on one row omits the value rather than 500-ing the
  // export.
  const insurance = readInsuranceIdentity(
    selection.has("INSURANCE") ? userRow : null,
  );

  // eslint-disable-next-line healthlog/no-utc-day-key -- UTC by design: file name stamp, not a day shown or compared
  const stamp = new Date().toISOString().slice(0, 10);
  const { t } = getServerTranslator(locale);

  const artefact: ArtefactInputs = {
    data,
    insurance,
    records: fhirRecords,
    germanAtc,
    includeCharts,
    locale,
    userTz,
    timeFormat: userRow?.timeFormat ?? "AUTO",
    dateFormat: userRow?.dateFormat ?? "AUTO",
    t,
  };

  const profile = {
    v: 2 as const,
    leaves: [...selection.leaves],
    format: input.format,
    rangeDays: Math.min(365, Math.max(1, range.days)),
    includeCharts,
  };

  await auditLog("health-record.export", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      format: input.format,
      days: range.days,
      startDate: range.start.toISOString(),
      endDate: range.end.toISOString(),
      charts: includeCharts,
      // The chosen leaf ids — never the values behind them.
      leaves: profile.leaves,
      ...(encounterId ? { encounterId } : {}),
    },
  });

  if (input.format === "fhir") {
    const json = buildBundleJson(artefact);
    await rememberChoices(user.id, practiceName, profile);
    annotate({
      meta: {
        format: "fhir",
        bytes: json.length,
        days: range.days,
        leafCount: profile.leaves.length,
      },
    });
    return new NextResponse(json, {
      status: 200,
      headers: {
        "Content-Type": "application/fhir+json; charset=utf-8",
        "Content-Disposition": `attachment; filename="healthlog-fhir-${stamp}.json"`,
        "Cache-Control": "no-store",
      },
    });
  }

  const pdfBytes = buildPdfBytes(artefact);
  // Both remaining formats carry the rendered PDF, so the artefact exists from
  // here on.
  await rememberChoices(user.id, practiceName, profile);

  if (input.format === "pdf") {
    annotate({
      meta: {
        format: "pdf",
        bytes: pdfBytes.byteLength,
        days: range.days,
        leafCount: profile.leaves.length,
      },
    });
    const buffer = pdfBytes.slice().buffer;
    return new NextResponse(buffer, {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="healthlog-report-${stamp}.pdf"`,
        "Content-Length": String(pdfBytes.byteLength),
        "Cache-Control": "no-store",
      },
    });
  }

  const zipped = buildPackageZip(artefact, pdfBytes);
  annotate({
    meta: {
      format: "package",
      bytes: zipped.byteLength,
      days: range.days,
      leafCount: profile.leaves.length,
    },
  });
  const zipBuffer = zipped.slice().buffer;
  return new NextResponse(zipBuffer, {
    status: 200,
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="healthlog-health-record-${stamp}.zip"`,
      "Content-Length": String(zipped.byteLength),
      "Cache-Control": "no-store",
    },
  });
});
