/**
 * GET /api/fhir/Patient/$everything — FHIR R4 `Patient-everything`.
 *
 * Returns every resource in the caller's own record in one `searchset` Bundle:
 * the Composition, the authoring Device, Patient, Coverage, every Observation
 * (vitals / glucose / labs / adherence / mood / wellness AND the cycle set),
 * MedicationStatements, MedicationAdministrations, Immunizations, Conditions,
 * Encounters, AllergyIntolerances, FamilyMemberHistories and the
 * DiagnosticReport (present when the window holds a vital sign).
 *
 * The set is the document export's, flattened — same builder, same order, same
 * `urn:uuid` entry identities, so a reference between two resources still
 * resolves inside the response and the operation can never quietly carry less
 * than the document does.
 *
 * Read-only; `userId` narrowed from `requireAuth`. A browser session needs a
 * recent sign-in or re-proof (`assertRecentCookieProof`). Offset paging applies across
 * the flattened resource list via `_count` (clamped ≤200) / `_offset`.
 */
import { NextRequest } from "next/server";

import {
  apiHandler,
  assertRecentCookieProof,
  requireAuth,
} from "@/lib/api-handler";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";
import { buildFhirDocumentBundle } from "@/lib/fhir/build-bundle";
import {
  FHIR_READ_SCOPE,
  loadFhirContext,
  operationOutcome,
  parsePaging,
  searchsetResponseFromEntries,
} from "@/lib/fhir/rest";

export const GET = apiHandler(async (request: NextRequest) => {
  const auth = await requireAuth(FHIR_READ_SCOPE);
  const { user, actor } = auth;
  // The whole record in one response: a browser session must have signed in
  // or re-proved within five minutes, like every other whole-record export.
  // A token is its own proof here, as before: the shipped app and the FHIR
  // read tokens call this route without an elevation, and a refusal would
  // read to the app as a dead session. The proof is the person's at the
  // keyboard: a guardian in a managed profile proves with their own factor.
  if (auth.authMethod === "cookie") {
    await assertRecentCookieProof(actor, auth.session.id);
  }
  annotate({ action: { name: "fhir.everything.read" } });

  // v1.30 — the FHIR REST face serves the SAME whole-record aggregate as
  // `/api/export/health-record` (the doctor-report builder), right down to
  // the decrypted insurance number on the Patient resource. That export
  // gates on the `doctorReport` module; this surface did not, so the module
  // could be off and `/api/fhir/*` still handed out the full record.
  //
  // REFUSE, NOT OMIT — deliberately, and unlike the sync delta feed. This is
  // a whole-record export, not an incremental feed: there is no partial
  // answer that is still a truthful FHIR Bundle, and no background client
  // depends on it draining to stay consistent. Mirroring the sibling export's
  // 403 `module.disabled` envelope (rather than an OperationOutcome) keeps
  // the errorCode the clients already branch on for a disabled module.
  const gate = await requireModuleEnabled(user.id, "doctorReport");
  if (!gate.enabled) return gate.response;

  const rl = await checkRateLimit(`fhir:${user.id}`, 120, 60 * 60 * 1000);
  if (!rl.allowed) {
    return operationOutcome(429, "throttled", "Rate limit exceeded");
  }

  const paging = parsePaging(request.nextUrl.searchParams);
  if ("error" in paging) {
    return operationOutcome(400, "invalid", paging.error);
  }
  const { count, offset } = paging;
  const { data, identity, germanAtc } = await loadFhirContext(user.id);

  const document = buildFhirDocumentBundle(data, identity, undefined, {
    germanAtc,
  });
  const all = document.entry;
  const page = all.slice(offset, offset + count);
  annotate({ meta: { total: all.length, count, offset } });
  return searchsetResponseFromEntries(
    request.nextUrl,
    page,
    all.length,
    count,
    offset,
  );
});
