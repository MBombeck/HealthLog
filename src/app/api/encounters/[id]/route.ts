/**
 * `GET    /api/encounters/{id}` — one owned, live visit with its links resolved.
 * `PATCH  /api/encounters/{id}` — edit it (partial; field-by-field).
 * `DELETE /api/encounters/{id}` — soft-delete it, and retire its appointment
 *          reminder with it.
 *
 * Owner-scoped by fetch-then-guard. `userId` is narrowed from auth; the body
 * never carries it.
 *
 * The status transitions are where the appointment arm lives. Moving a visit to
 * DONE closes the checkup it was filed against — on the transition, so re-saving
 * a completed visit does not push that checkup's next due date out again.
 * Moving it to CANCELLED or NO_SHOW stops its reminder without deleting the
 * row, so the history stays honest. Moving its date re-anchors the reminder it
 * already owns and never mints a second.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { invalidateUserHealthContext } from "@/lib/cache/invalidate";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { overwriteDetails } from "@/lib/sharing/audit-details";
import { apiSuccess, apiError, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { encounterUpdateSchema } from "@/lib/validations/encounters";
import { encounterKindLabel } from "@/lib/encounters/kind-label";
import { toEncounterDTO } from "@/lib/encounters/dto";
import { encounterFieldUpdate } from "@/lib/encounters/field-update";
import {
  planQuestionReplace,
  questionRefusal,
  type QuestionRefusal,
} from "@/lib/encounters/question-writes";
import {
  ENCOUNTER_WITH_QUESTIONS_INCLUDE,
  applyEncounterLinks,
  closeCheckupForVisit,
  findOwnAppointmentReminderId,
  loadEncounterLinks,
  resolveClosableReminder,
  resolveOwnedPractitioner,
  resolveOwnerNotificationContext,
  retireAppointmentReminderForVisit,
  retireOrphanedAppointmentReminders,
  shouldHaveReminder,
  syncAppointmentReminder,
} from "@/lib/encounters/service";
import { lockVisit } from "@/lib/encounters/visit-lock";
import {
  recordUnknownKeys,
  summarizeRestoreSkips,
  type RestoreSkipLog,
} from "@/lib/export/restore-skips";
import { actingDomainVisibility } from "@/lib/sharing/acting-domains";
import { withRelated } from "@/lib/links/related";
import {
  loadEncounterSeriesRefs,
  seriesRelationUpdate,
} from "@/lib/treatment-series/service";

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const { user, grantId } = await requireRecordAuth("read", "profile");

    const { id } = await params;
    const row = await prisma.encounter.findUnique({
      where: { id },
      include: ENCOUNTER_WITH_QUESTIONS_INCLUDE,
    });
    if (!row || row.userId !== user.id || row.deletedAt !== null) {
      return apiError("Visit not found", 404);
    }

    const visible = await actingDomainVisibility(prisma, grantId);
    const [links, seriesRefs] = await Promise.all([
      loadEncounterLinks(prisma, user.id, id, visible),
      loadEncounterSeriesRefs(prisma, user.id, [row]),
    ]);

    annotate({
      action: {
        name: "encounter.visit.read",
        entity_type: "encounter",
        entity_id: id,
      },
    });

    return apiSuccess(
      await withRelated(
        prisma,
        { ...toEncounterDTO(row, links), series: seriesRefs.get(id) ?? null },
        {
          userId: user.id,
          grantId,
          kind: "encounter",
          id,
        },
      ),
    );
  },
);

/** The answer to a visit edit that was refused. */
function editRefusal(
  refusal:
    | "contradictory-reminder"
    | "unknown-practitioner"
    | "unknown-series"
    | "unknown-reminder"
    | QuestionRefusal,
): Response {
  switch (refusal) {
    case "contradictory-reminder":
      return apiError(
        "A booked visit cannot also close a checkup. It has not happened yet",
        422,
        { errorCode: "encounter.reminder-conflict" },
      );
    case "unknown-practitioner":
      return apiError("Practitioner not found", 404, {
        errorCode: "encounter.practitioner-not-found",
      });
    case "unknown-series":
      return apiError("Treatment series not found", 404, {
        errorCode: "encounter.series-not-found",
      });
    case "unknown-reminder":
      return apiError("Checkup not found", 404, {
        errorCode: "encounter.reminder-not-found",
      });
    default:
      return questionRefusal(refusal);
  }
}

export const PATCH = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user, grantId } = await requireRecordAuth("manage", "profile");

    const { id } = await params;
    const existing = await prisma.encounter.findUnique({ where: { id } });
    if (
      !existing ||
      existing.userId !== user.id ||
      existing.deletedAt !== null
    ) {
      return apiError("Visit not found", 404);
    }

    const parsed = await parseJsonBody(request, encounterUpdateSchema, {
      // Fifty questions of 500 characters each, beside the visit's own text.
      maxBytes: 256 * 1024,
      errorCode: "encounter.invalid",
    });
    if (!parsed.ok) return parsed.error;

    const entry = parsed.data;
    const { timezone, locale } = await resolveOwnerNotificationContext(user.id);
    const now = new Date();

    // The state the visit will be in once this edit lands. Both the reminder
    // decision and the checkup decision read from here rather than from the
    // body, so an edit that moves only the date is judged against the status
    // the visit already has.
    const nextOccurredAt = entry.occurredAt
      ? new Date(entry.occurredAt)
      : existing.occurredAt;
    const nextStatus = entry.status ?? existing.status;

    const skips: RestoreSkipLog = [];

    const outcome = await prisma.$transaction(async (tx) => {
      const scope = { userId: user.id, encounterId: id };
      const writeQuestions = await planQuestionReplace(tx, scope, entry);
      if (typeof writeQuestions === "string") return writeQuestions;
      const visible = await actingDomainVisibility(tx, grantId);
      let practitionerId = existing.practitionerId;
      let practitionerName: string | null = null;

      if (entry.practitionerId !== undefined) {
        if (entry.practitionerId === null) {
          practitionerId = null;
        } else {
          const resolved = await resolveOwnedPractitioner(
            tx,
            user.id,
            entry.practitionerId,
          );
          if (!resolved) return "unknown-practitioner" as const;
          practitionerId = resolved.id;
          practitionerName = resolved.name;
        }
      } else if (practitionerId) {
        const resolved = await resolveOwnedPractitioner(
          tx,
          user.id,
          practitionerId,
        );
        practitionerName = resolved?.name ?? null;
      }

      const data = encounterFieldUpdate(entry, nextOccurredAt);
      const series = await seriesRelationUpdate(tx, user.id, entry.seriesId);
      if (series === "unknown-series") return series;
      if (series) data.series = series;
      if (entry.practitionerId !== undefined) {
        data.practitioner = practitionerId
          ? { connect: { id: practitionerId } }
          : { disconnect: true };
      }

      // The appointment reminder this visit OWNS, resolved through the engine
      // table rather than by reading the visit's own foreign key. Reading the
      // key answers a different question — what the visit points at — and the
      // two stop agreeing the moment the key is re-pointed at a checkup.
      const ownAppointmentReminderId = await findOwnAppointmentReminderId(
        tx,
        user.id,
        id,
      );

      let reminderId = existing.reminderId;

      const wantsReminder = shouldHaveReminder(nextStatus, nextOccurredAt, now);
      // The same contradiction the create arm refuses, and it has to be
      // refused here too: a body that books a visit AND names the checkup it
      // closed would walk the foreign key off the visit's own reminder,
      // leaving it live, armed and unreachable.
      if (wantsReminder && entry.reminderId) {
        return "contradictory-reminder" as const;
      }
      // A visit that is no longer a future appointment keeps its own
      // reminder row, switched off by the same sync.
      if (wantsReminder || ownAppointmentReminderId) {
        reminderId = await syncAppointmentReminder(
          tx,
          {
            userId: user.id,
            occurredAt: nextOccurredAt,
            practitionerName,
            kindLabel: encounterKindLabel(entry.kind ?? existing.kind, locale),
            status: nextStatus,
            existingReminderId: ownAppointmentReminderId,
          },
          timezone,
          now,
        );
      }

      // A body may re-point the visit at the checkup it closes.
      if (entry.reminderId !== undefined) {
        if (entry.reminderId === null) {
          reminderId = ownAppointmentReminderId;
        } else {
          const checkup = await resolveClosableReminder(
            tx,
            user.id,
            entry.reminderId,
          );
          if (!checkup) return "unknown-reminder" as const;
          reminderId = checkup.id;
        }
      }

      if (reminderId !== existing.reminderId) {
        data.reminder = reminderId
          ? { connect: { id: reminderId } }
          : { disconnect: true };
      }

      const updated = await tx.encounter.update({ where: { id }, data });

      await writeQuestions();
      await applyEncounterLinks(tx, user.id, id, entry);

      // Filing the visit as done closes the checkup it names — on the
      // TRANSITION, not on every edit of a visit that is already done.
      //
      // `satisfyReminder` is forward-only, which means an older instant is a
      // no-op and a NEWER one always advances. So re-saving a completed visit
      // would push the checkup's next due date out again, as if the person had
      // been a second time. Gating on the transition is what makes re-filing
      // genuinely idempotent rather than merely non-erroring.
      const closesCheckupNow =
        nextStatus === "DONE" && existing.status !== "DONE";
      if (closesCheckupNow && reminderId) {
        const checkup = await resolveClosableReminder(tx, user.id, reminderId);
        if (checkup) {
          // Same domain fence as the create arm: closing a checkup is a
          // measurements write, and a health-background delegate may edit the
          // visit without being able to perform it.
          if (visible("measurements")) {
            await closeCheckupForVisit(
              tx,
              checkup,
              timezone,
              nextOccurredAt,
              now,
            );
          } else {
            recordUnknownKeys(
              skips,
              "checkupClosure",
              [checkup.id],
              [checkup.id],
            );
          }
        }
      }

      // Nothing this account owns may be left armed for a visit that does not
      // point at it. Runs after the write so the row just minted, whose key is
      // set one statement earlier, is never mistaken for a stray.
      await retireOrphanedAppointmentReminders(tx, user.id, now);

      return { updated };
    });

    if (typeof outcome === "string") return editRefusal(outcome);

    const row = await prisma.encounter.findUniqueOrThrow({
      where: { id },
      include: ENCOUNTER_WITH_QUESTIONS_INCLUDE,
    });
    const visible = await actingDomainVisibility(prisma, grantId);
    const [links, seriesRefs] = await Promise.all([
      loadEncounterLinks(prisma, user.id, id, visible),
      loadEncounterSeriesRefs(prisma, user.id, [row]),
    ]);

    await auditLog("encounter.visit.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        encounterId: id,
        // The free text is deliberately absent: it is encrypted PHI and the
        // audit table is not a second copy of the record.
        ...overwriteDetails({
          before: {
            occurredAt: existing.occurredAt,
            status: existing.status,
            kind: existing.kind,
            laterality: existing.laterality,
            practitionerId: existing.practitionerId,
            seriesId: existing.seriesId,
          },
          after: {
            occurredAt: outcome.updated.occurredAt,
            status: outcome.updated.status,
            kind: outcome.updated.kind,
            laterality: outcome.updated.laterality,
            practitionerId: outcome.updated.practitionerId,
            seriesId: outcome.updated.seriesId,
          },
          redacted: entry.questions ? ["questions"] : [],
        }),
      },
    });

    // A rescheduled / re-statused visit must reach the cached daily-digest /
    // snapshot cells (Today rail) on the next read — evict the analytics bucket.
    invalidateUserHealthContext(user.id);

    annotate({
      action: {
        name: "encounter.visit.update",
        entity_type: "encounter",
        entity_id: id,
      },
      meta: { status: row.status },
    });

    return apiSuccess({
      ...toEncounterDTO(row, links, summarizeRestoreSkips(skips)),
      series: seriesRefs.get(id) ?? null,
    });
  },
);

export const DELETE = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireRecordAuth("manage", "profile");

    const { id } = await params;
    const existing = await prisma.encounter.findUnique({ where: { id } });
    if (!existing || existing.userId !== user.id) {
      return apiError("Visit not found", 404);
    }

    // Already tombstoned: deleting twice is a no-op that still succeeds.
    if (existing.deletedAt === null) {
      const at = new Date();
      await prisma.$transaction(async (tx) => {
        // The visit before its reminder, like every edit. Null: another
        // device deleted it since, and its first deletion stands.
        const scope = { userId: user.id, encounterId: id };
        if (!(await lockVisit(tx, scope))) return;
        // Only the visit's OWN appointment reminder goes with it, and it is
        // found by the relation rather than by the foreign key: a visit whose
        // key points at a checkup still owns its appointment row, and reading
        // the key would leave that row armed for a visit that no longer exists.
        // Retired BEFORE the tombstone, while the relation still resolves.
        await retireAppointmentReminderForVisit(tx, user.id, id, at);
        await tx.encounter.update({ where: { id }, data: { deletedAt: at } });
        // A checkup the visit closed belongs to the person's preventive-care
        // list and outlives it; the sweep below only reaps appointment rows.
        await retireOrphanedAppointmentReminders(tx, user.id, at);
      });
    }

    await auditLog("encounter.visit.delete", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        encounterId: id,
        occurredAt: existing.occurredAt.toISOString(),
        status: existing.status,
      },
    });

    // A removed visit must leave the cached daily-digest / snapshot cells
    // (Today rail) on the next read — evict the analytics bucket.
    invalidateUserHealthContext(user.id);

    annotate({
      action: {
        name: "encounter.visit.delete",
        entity_type: "encounter",
        entity_id: id,
      },
    });

    return apiSuccess({ deleted: true });
  },
);
