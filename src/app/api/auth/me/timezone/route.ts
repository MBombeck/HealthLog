/**
 * PUT /api/auth/me/timezone
 *
 * v1.4.25 — per-user timezone setter. Lifts the timezone write
 * out of `PUT /api/auth/profile` so the picker UI can post the
 * single field without round-tripping email/heightCm/etc, and so
 * the change pipeline (validate → write → invalidate-cache) is
 * isolated from the heavier profile patch.
 *
 * Auth: cookie session OR Bearer token.
 * Audit: `user.timezone.update` with the old + new zone.
 *
 * Validation: the body is `{ "timezone": "Europe/Berlin" }`. We
 * accept any string the runtime's `Intl.DateTimeFormat` constructor
 * accepts — i.e. every IANA zone the active Node engine knows about.
 * Rejecting unknown zones at the API surface stops a malformed
 * client from poisoning the column with a value the resolver
 * would later have to defend against.
 *
 * `onlyIfUnset: true` fills a profile that holds no usable zone and never
 * replaces one: a client that offers its device's zone unasked sends it. The
 * answer is the zone the profile has afterwards. Refused inside a managed
 * profile: the device there is the guardian's, not the record's.
 */
import { NextRequest } from "next/server";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  apiError,
  apiSuccess,
  getClientIp,
  safeJson,
} from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { isValidTimezone } from "@/lib/tz/resolver";
import {
  afterIdentityFieldsChanged,
  writeUserTimezone,
} from "@/lib/auth/identity-change";

export const PUT = apiHandler(async (request: NextRequest) => {
  const { user, actor } = await requireAuth();
  annotate({ action: { name: "user.timezone.update" } });

  const { data: body, error: jsonError } = await safeJson(request, {
    maxBytes: 64 * 1024,
  });
  if (jsonError) return jsonError;

  const tz =
    body && typeof (body as { timezone?: unknown }).timezone === "string"
      ? ((body as { timezone: string }).timezone || "").trim()
      : "";

  if (!isValidTimezone(tz)) {
    return apiError("Not a valid IANA timezone.", 422);
  }

  // Anything but a boolean is refused: read as "not set", a client's "true"
  // would replace the zone it asked to keep.
  const { onlyIfUnset = false } = body as { onlyIfUnset?: unknown };
  if (typeof onlyIfUnset !== "boolean") {
    return apiError("onlyIfUnset must be a boolean.", 422);
  }
  if (onlyIfUnset && actor.id !== user.id) {
    return apiError("A device's zone fills only its owner's profile.", 403);
  }

  // Read under the row's lock, so a zone chosen meanwhile stays.
  const { before, kept } = await writeUserTimezone(user.id, async (tx) => {
    const before = await tx.user.findUnique({
      where: { id: user.id },
      select: { timezone: true },
    });
    const kept = onlyIfUnset && isValidTimezone(before?.timezone ?? "");
    if (!kept) {
      await tx.user.update({
        where: { id: user.id },
        data: { timezone: tz },
      });
    }
    return { before, kept };
  });
  if (kept) return apiSuccess({ timezone: before!.timezone });

  // The zone cache, the medication day grid and the supplement nutrient
  // rows keyed by the local day of the dose: the same refresh every writer
  // of the zone runs.
  await afterIdentityFieldsChanged(user.id, {
    anthropometrics: false,
    timezone: (before?.timezone ?? null) !== tz,
  });

  await auditLog("user.timezone.update", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      previous: before?.timezone ?? null,
      next: tz,
    },
  });

  annotate({
    meta: {
      timezone_previous: before?.timezone ?? null,
      timezone_next: tz,
    },
  });

  return apiSuccess({ timezone: tz });
});
