/**
 * `GET  /api/vaccinations` — the account's immunization log, series resolved.
 * `POST /api/vaccinations` — log one dose, optionally pre-linked to the page
 *                            it was transcribed from.
 *
 * Classified `profile`: an immunization history is health background in the
 * same sense as the allergy list and the visit record already under that
 * domain. No credential, no integration, no outbound channel.
 *
 * The module gate governs the SURFACES, not this route. A disabled
 * `vaccinations` module hides the nav entry, the dashboard and report leaves
 * and the picker; the data routes stay reachable so a restore or an import
 * keeps working and re-enabling the module finds every row intact. That is the
 * `medications` posture, and the route-gate inventory records it.
 *
 * `userId` is narrowed from auth and fed to the Prisma `where`; it is never a
 * body field. The `data` object is built field-by-field.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import {
  apiSuccess,
  apiError,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { withIdempotency } from "@/lib/idempotency";
import { apiListSuccess } from "@/lib/api/list-cap";
import { listPage } from "@/lib/http/list-query";
import { encryptToBytes } from "@/lib/ai/coach/bytes-codec";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import {
  vaccinationCreateSchema,
  vaccinationListQuerySchema,
} from "@/lib/validations/vaccinations";
import {
  toVaccinationDTO,
  type VaccinationListDTO,
} from "@/lib/vaccinations/dto";
import {
  VACCINATION_INCLUDE,
  applyVaccinationLinks,
  resolveOwnedCustomVaccine,
  resolveOwnedEncounter,
  resolveOwnedPractitioner,
  resolveOwnerTimezone,
  resolveSeriesFor,
} from "@/lib/vaccinations/service";
import { satisfyBoostersForDose } from "@/lib/vaccinations/satisfy-matching";
import { resolveRenewals } from "@/lib/vaccinations/renewal";
import { actingDomainVisibility } from "@/lib/sharing/acting-domains";

export const GET = apiHandler(async (request: NextRequest) => {
  const { user, grantId } = await requireRecordAuth("read", "profile");

  const params = new URL(request.url).searchParams;
  const parsed = vaccinationListQuerySchema.safeParse({
    antigenSlug: params.get("antigenSlug") ?? undefined,
    from: params.get("from") ?? undefined,
    to: params.get("to") ?? undefined,
    limit: params.get("limit") ?? undefined,
    offset: params.get("offset") ?? undefined,
  });
  if (!parsed.success) {
    return returnAllZodIssues(parsed.error, 422, {
      errorCode: "vaccination.invalid",
    });
  }

  const query = parsed.data;
  // A lifetime document but a small one: the default page already covers a
  // long life, and `meta.truncated` says when it does not.
  const take = query.limit ?? 300;

  const [{ rows, cap }, series] = await Promise.all([
    listPage(take, (overTake) =>
      prisma.vaccinationRecord.findMany({
        where: {
          userId: user.id,
          deletedAt: null,
          ...(query.antigenSlug ? { antigenSlug: query.antigenSlug } : {}),
          ...(query.from || query.to
            ? {
                occurredAt: {
                  ...(query.from ? { gte: new Date(query.from) } : {}),
                  ...(query.to ? { lte: new Date(query.to) } : {}),
                },
              }
            : {}),
        },
        // Two doses on one day are common (a combined appointment); the id
        // keeps the page boundary between them stable.
        orderBy: [{ occurredAt: "desc" }, { id: "desc" }],
        skip: query.offset ?? 0,
        take: overTake,
        include: VACCINATION_INCLUDE,
      }),
    ),
    // Over the WHOLE live set, never over the filtered page: a position is a
    // count of what came before it, so deriving it from a window would report
    // the oldest dose in that window as the first one ever given.
    resolveSeriesFor(prisma, user.id),
  ]);

  // v1.39 (#1005) — the renewal state of each antigen, from the booster the
  // person confirmed. That reminder lives in the measurements section, so a
  // grant that opened only the health background gets null rather than a
  // reminder it was never given.
  const visible = await actingDomainVisibility(prisma, grantId);
  const renewals = visible("measurements")
    ? resolveRenewals(
        await prisma.measurementReminder.findMany({
          where: {
            userId: user.id,
            deletedAt: null,
            vaccinationAntigen: { not: null },
          },
          select: {
            id: true,
            vaccinationAntigen: true,
            nextDueAt: true,
            enabled: true,
          },
        }),
        new Date(),
        await resolveOwnerTimezone(user.id),
      )
    : null;

  annotate({
    action: { name: "vaccination.record.list", entity_type: "vaccination" },
    meta: { count: rows.length, filtered: Boolean(query.antigenSlug) },
  });

  const body: VaccinationListDTO = {
    vaccinations: rows.map((row) =>
      toVaccinationDTO(row, series.get(row.id) ?? []),
    ),
    renewals,
  };
  return apiListSuccess(body, cap);
});

// A double-tap on "save" must not log the same dose twice.
export const POST = apiHandler(withIdempotency<[NextRequest]>(postVaccination));

async function postVaccination(request: NextRequest): Promise<Response> {
  const { user } = await requireRecordAuth("write", "profile");

  const timezone = await resolveOwnerTimezone(user.id);
  const parsed = await parseJsonBody(
    request,
    vaccinationCreateSchema(timezone),
    {
      maxBytes: 32 * 1024,
      action: "vaccination.record.validation-failed",
      countIssues: true,
      errorCode: "vaccination.invalid",
    },
  );
  if (!parsed.ok) return parsed.error;

  const entry = parsed.data;
  const occurredAt = entry.occurredAt;

  // Filled inside the transaction, read after it for the wide event: an
  // annotation is not worth holding a transaction open for.
  let satisfiedReminderIds: string[] = [];

  const created = await prisma.$transaction(async (tx) => {
    // Every id the body carries is re-narrowed to the resolved account before
    // anything is written. A practice or a visit the caller does not own is a
    // refusal rather than a silently dropped field: the person named one and
    // would otherwise watch the dose save without it.
    if (entry.practitionerId) {
      const owned = await resolveOwnedPractitioner(
        tx,
        user.id,
        entry.practitionerId,
      );
      if (!owned) return "unknown-practitioner" as const;
    }
    if (entry.encounterId) {
      const owned = await resolveOwnedEncounter(tx, user.id, entry.encounterId);
      if (!owned) return "unknown-encounter" as const;
    }
    if (entry.customVaccineId) {
      const owned = await resolveOwnedCustomVaccine(
        tx,
        user.id,
        entry.customVaccineId,
      );
      if (!owned) return "unknown-custom-vaccine" as const;
    }

    // Field-by-field — never spread the parsed object whole.
    const row = await tx.vaccinationRecord.create({
      data: {
        userId: user.id,
        occurredAt,
        antigenSlug: entry.antigenSlug ?? null,
        vaccineName: entry.vaccineName ?? null,
        doseNumber: entry.doseNumber ?? null,
        seriesDoses: entry.seriesDoses ?? null,
        lotNumber: entry.lotNumber ?? null,
        lotExpiresOn: entry.lotExpiresOn
          ? dayKeyAsUtcMidnight(entry.lotExpiresOn)
          : null,
        site: entry.site ?? null,
        practitionerId: entry.practitionerId ?? null,
        encounterId: entry.encounterId ?? null,
        customVaccineId: entry.customVaccineId ?? null,
        noteEncrypted: entry.note ? encryptToBytes(entry.note) : null,
      },
      select: { id: true },
    });

    await applyVaccinationLinks(tx, user.id, row.id, entry.documentIds);

    // The booster arm, inside the same transaction so a dose that failed to
    // save cannot leave a reminder looking settled. It runs on the OWNER's
    // reminders, which is correct even when a delegate is transcribing: it is
    // the owner's booster plan, and filing their Impfpass is exactly the work
    // that should settle it.
    const boosters = await satisfyBoostersForDose(
      tx,
      user.id,
      {
        id: row.id,
        antigenSlug: entry.antigenSlug ?? null,
        customVaccineId: entry.customVaccineId ?? null,
      },
      timezone,
    );
    satisfiedReminderIds = boosters.satisfiedReminderIds;
    if (boosters.primaryReminderId) {
      await tx.vaccinationRecord.update({
        where: { id: row.id },
        data: { reminderId: boosters.primaryReminderId },
      });
    }

    return tx.vaccinationRecord.findUniqueOrThrow({
      where: { id: row.id },
      include: VACCINATION_INCLUDE,
    });
  });

  if (created === "unknown-practitioner") {
    return apiError("Practitioner not found", 404, {
      errorCode: "vaccination.practitioner-not-found",
    });
  }
  if (created === "unknown-encounter") {
    return apiError("Visit not found", 404, {
      errorCode: "vaccination.encounter-not-found",
    });
  }
  if (created === "unknown-custom-vaccine") {
    return apiError("Vaccine not found", 404, {
      errorCode: "vaccination.custom-vaccine-not-found",
    });
  }

  const series = await resolveSeriesFor(prisma, user.id);

  await auditLog("vaccination.record.create", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: {
      vaccinationId: created.id,
      occurredAt: created.occurredAt.toISOString(),
      antigenSlug: created.antigenSlug,
      customVaccineId: created.customVaccineId,
      // The note is deliberately absent: it is encrypted PHI and the audit
      // table is not a second copy of the record.
    },
  });

  annotate({
    action: {
      name: "vaccination.record.create",
      entity_type: "vaccination",
      entity_id: created.id,
    },
    meta: {
      antigen_source: created.antigenSlug
        ? "catalog"
        : created.customVaccineId
          ? "custom"
          : "free-text",
      linked_documents: entry.documentIds?.length ?? 0,
      satisfied_boosters: satisfiedReminderIds.length,
    },
  });
  for (const reminderId of satisfiedReminderIds) {
    annotate({
      action: {
        name: "vaccination.booster.satisfied",
        entity_type: "measurement-reminder",
        entity_id: reminderId,
      },
      meta: {
        antigen_source: created.antigenSlug
          ? "catalog"
          : created.customVaccineId
            ? "custom"
            : "free-text",
      },
    });
  }

  return apiSuccess(
    toVaccinationDTO(created, series.get(created.id) ?? []),
    201,
  );
}
