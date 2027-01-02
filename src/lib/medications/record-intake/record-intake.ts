/**
 * Record one dose of one medication: `POST /api/medications/{id}/intake`.
 *
 * The route authenticates (WRITE over the `medications` section), runs the
 * intake guard, parses the body and answers the schema refusal and the
 * delegated outcome-change refusal; the injection-site check, the slot
 * attribution, the replay and dedup answers, the write and every tail after
 * it run here, in the order they always ran.
 */
import type { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { isP2002 } from "@/lib/prisma-errors";
import { slotOfStoredRow } from "@/lib/medications/ad-hoc-intake";
import type { SessionUser } from "@/lib/auth/session-user";
import type { intakeSchema } from "@/lib/validations/medication";
import { resolveInjectionSiteForWrite } from "@/lib/medications/injection-site-write";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import { reconcileOneShotState } from "@/lib/medications/lifecycle";
import { invalidateUserMedications } from "@/lib/cache/invalidate";
import { afterDoseChange } from "@/lib/medications/after-dose-change";
import { recordedEventOf } from "@/lib/notifications/medication-intake-recorded";
import { notifyDelegatedIntake } from "@/lib/notifications/delegated-intake";
import { refreshDoseSlot } from "@/lib/medications/dose-day-refresh";
import { plannedDoseOfSameTap } from "@/lib/medications/scheduling/as-needed-take";
import { isOfAnotherPlan } from "@/lib/medications/scheduling/repeats-held-take";
import { resolveNewTake } from "@/lib/medications/scheduling/nearest-open-slot";
import {
  findKeyedIntake,
  KEY_REUSED,
} from "@/lib/medications/scheduling/replaced-outcome";
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import {
  resolveIntakeAttribution,
  type IntakeWriteRefusal,
} from "./attribution";
import {
  findReplayedIntake,
  writeIntake,
  type IntakeWriteResult,
  takenViaOf,
} from "./write";
import { claimTake } from "@/lib/medications/scheduling/slot-move";
import { fireAndForget } from "@/lib/logging/fire-and-forget";

export type IntakeInput = z.output<typeof intakeSchema>;

type WrittenIntake = Extract<IntakeWriteResult, { kind: "written" }>;

export type RecordIntakeOutcome =
  | IntakeWriteRefusal
  | Exclude<IntakeWriteResult, WrittenIntake>
  | {
      kind: "recorded";
      event: WrittenIntake["event"];
      slotInstant: Date | null;
    }
  | {
      kind: "alreadyTaken";
      row: MedicationIntakeEvent;
      slotInstant: Date | null;
    };

interface RecordIntakeContext {
  user: Pick<SessionUser, "id" | "timezone">;
  actorId: string;
  medicationId: string;
  intakeSource: "API" | "WEB";
  isDelegated: boolean;
  ipAddress: string | null;
  originDeviceToken: string | null;
}

/**
 * Resolve + server-validate the optional injection site. Load the
 * medication's delivery form + tracking opt-in + per-medication allowed
 * sites, plus the user's global exclusion deny-list. A site outside the
 * effective allowed set is a hard 422; a site on a non-injection /
 * tracking-off med (or a skip) is silently dropped.
 */
async function resolveInjectionSite(
  ctx: RecordIntakeContext,
  data: IntakeInput,
): Promise<
  { kind: "site"; site: InjectionSiteKey | null } | IntakeWriteRefusal
> {
  const { user, medicationId: id } = ctx;
  const { injectionSite, skipped } = data;
  let resolvedInjectionSite: InjectionSiteKey | null = null;
  if (injectionSite !== undefined) {
    const [med, userRow] = await Promise.all([
      prisma.medication.findUnique({
        where: { id },
        select: {
          deliveryForm: true,
          trackInjectionSites: true,
          allowedInjectionSites: true,
        },
      }),
      prisma.user.findUnique({
        where: { id: user.id },
        select: { globalExcludedInjectionSites: true },
      }),
    ]);
    const resolution = resolveInjectionSiteForWrite({
      submitted: injectionSite,
      taken: !skipped,
      deliveryForm: med?.deliveryForm ?? "ORAL",
      trackInjectionSites: med?.trackInjectionSites ?? false,
      allowedInjectionSites: (med?.allowedInjectionSites ??
        []) as InjectionSiteKey[],
      globalExcludedInjectionSites: (userRow?.globalExcludedInjectionSites ??
        []) as InjectionSiteKey[],
    });
    if (resolution.kind === "disallowed") {
      annotate({
        action: { name: "medication.intake.injection_site.disallowed" },
        meta: { medication_id: id, site: resolution.site },
      });
      return {
        kind: "refused",
        message: "Injection site is not allowed for this medication",
        errorCode: "medications.intake.injection_site.disallowed",
      };
    }
    resolvedInjectionSite = resolution.site;
  }
  return { kind: "site", site: resolvedInjectionSite };
}

/** The audit row, the event, the caches, the rollup and the lifecycle. */
async function recordAfterWrite(
  ctx: RecordIntakeContext,
  skipped: boolean,
  event: WrittenIntake["event"],
): Promise<void> {
  const { user, medicationId: id } = ctx;
  await auditLog("medication.intake", {
    userId: user.id,
    ipAddress: ctx.ipAddress,
    details: {
      medicationId: id,
      eventId: event.id,
      skipped,
    },
  });

  annotate({
    action: {
      name: "medication.intake",
      entity_type: "intake_event",
      entity_id: event.id,
    },
    meta: {
      medication_id: id,
      skipped,
    },
  });

  // Bust per-user medications + compliance + achievement
  // caches so the next read reflects the dose event.
  invalidateUserMedications(user.id);

  // Refresh the persistent compliance rollup for the
  // affected day. The hook is best-effort; failures annotate but never
  // block the user's POST response.
  await refreshDoseSlot({
    userId: user.id,
    medicationId: id,
    scheduledFor: event.scheduledFor,
    tz: user.timezone,
  });

  // One-shot lifecycle reconciliation. A `oneShot` medication
  // has at most one live intake; the helper re-reads the most recent
  // non-skipped intake and flips `active` to match. Idempotent on
  // non-one-shot medications (the underlying updateMany is gated by
  // `oneShot:true`). The flip runs AFTER the intake row is committed
  // so a flaky write never deactivates a medication that didn't
  // actually receive its dose.
  const reconcileAction = await reconcileOneShotState(prisma, id, user.id);
  if (reconcileAction !== "noop") {
    invalidateUserMedications(user.id);
  }
}

/** The tails that never affect the response. */
function startTails(
  ctx: RecordIntakeContext,
  skipped: boolean,
  event: WrittenIntake["event"],
): void {
  const { user, medicationId: id } = ctx;
  // (#22) — silent cross-device intake sync: wake the user's OTHER iOS
  // devices so a running Live Activity / widget reconciles this dose.
  // Coalesced per user, best-effort — never affects the response.
  afterDoseChange({
    scope: "intakes",
    userId: user.id,
    originDeviceToken: ctx.originDeviceToken,
    recorded: recordedEventOf(
      event,
      ctx.intakeSource === "WEB" ? "WEB" : "APP",
    ),
  });

  // "Somebody else marked your dose". This route has no snooze arm,
  // so the state is whichever of the two markings the payload carried. The
  // helper refuses on self, so a person marking their own dose is unaffected.
  // Fire and forget, like every neighbour above. The dispatcher awaits each
  // channel in the cascade, so an unreachable one would have added its whole
  // timeout to the caregiver's request — the person standing next to the
  // patient waiting for a dose to register. The helper never throws, and the
  // owner learning a moment later is the right trade against the tick being
  // slow. The integration test already polls the ledger rather than relying on
  // the await, so nothing about the proof weakens.
  fireAndForget(
    () =>
      notifyDelegatedIntake({
        ownerId: user.id,
        actorId: ctx.actorId,
        medicationId: id,
        status: skipped ? "skipped" : "taken",
      }),
    { action: "notification.delegated_intake.send" },
  );
}

/**
 * A take that names no slot (no `scheduledFor`, no pin) goes through the
 * shared new-take rule: the nearest open slot of the day when the band has
 * none, and a repeat of a recorded take answers with that row
 * (`nearest-open-slot.ts`). Everything else keeps the attribution.
 */
async function bindUnnamedTake(
  ctx: RecordIntakeContext,
  data: IntakeInput,
  attribution: Extract<
    Awaited<ReturnType<typeof resolveIntakeAttribution>>,
    { kind: "attributed" }
  >,
): Promise<{
  canonicalSlot: Date | null;
  attributionSource: typeof attribution.attributionSource;
  alreadyTaken: MedicationIntakeEvent | null;
}> {
  const kept = {
    canonicalSlot: attribution.canonicalSlot,
    attributionSource: attribution.attributionSource,
    alreadyTaken: null,
  };
  if (
    data.skipped ||
    data.extraDose === true ||
    // A name that belongs to an earlier dose names none.
    (data.scheduledFor !== undefined && !attribution.heldByAnotherDose) ||
    data.forceSlotInstant !== undefined
  ) {
    return kept;
  }
  const resolution = await resolveNewTake({
    userId: ctx.user.id,
    medicationId: ctx.medicationId,
    userTz: ctx.user.timezone,
    takenAt: data.takenAt ?? new Date(),
    bandSlot: attribution.canonicalSlot,
    takenVia: takenViaOf(ctx.intakeSource),
  });
  if (resolution.kind === "alreadyTaken") {
    if (
      data.scheduledFor &&
      (await isOfAnotherPlan(
        {
          userId: ctx.user.id,
          medicationId: ctx.medicationId,
          userTz: ctx.user.timezone,
          named: data.scheduledFor,
          takenAt: data.takenAt ?? new Date(),
        },
        resolution.row,
      ))
    ) {
      return { ...kept, canonicalSlot: null, attributionSource: "USER_PIN" };
    }
    return {
      ...kept,
      canonicalSlot: resolution.row.scheduledFor,
      alreadyTaken: resolution.row,
    };
  }
  if (resolution.kind === "slot") {
    return {
      canonicalSlot: resolution.slot,
      // The slot handed on was no longer the clock's own: a take pinned to it
      // above read as the clock's, and the ledger gave it to another dose.
      attributionSource:
        resolution.slot.getTime() === attribution.canonicalSlot?.getTime()
          ? attribution.attributionSource
          : resolution.attributionSource,
      alreadyTaken: null,
    };
  }
  return resolution.extra
    ? { canonicalSlot: null, attributionSource: "USER_PIN", alreadyTaken: null }
    : kept;
}

/**
 * The planned dose a tap repeats beside a plan for as needed: one that names no
 * dose and is no extra one. A key of its own makes it no second dose.
 */
async function answerSameTap(
  ctx: RecordIntakeContext,
  data: IntakeInput,
  takenAt: Date | null,
): Promise<RecordIntakeOutcome | null> {
  const namesDose =
    data.forceSlotInstant !== undefined ||
    (data.scheduledFor !== undefined &&
      data.scheduledFor.getTime() !== takenAt?.getTime());
  if (!takenAt || data.extraDose || namesDose) {
    return null;
  }
  const same = await plannedDoseOfSameTap({
    userId: ctx.user.id,
    medicationId: ctx.medicationId,
    takenAt,
  });
  const row =
    same && (await claimTake(prisma, same, takenViaOf(ctx.intakeSource)));
  return row && { kind: "alreadyTaken", row, slotInstant: row.scheduledFor };
}

/** The answer to a write whose key the ledger knows, null for a new key. */
async function answerKnownKey(
  ctx: RecordIntakeContext,
  idempotencyKey: string | undefined,
): Promise<RecordIntakeOutcome | null> {
  if (!idempotencyKey) return null;
  const row = await findKeyedIntake(prisma, ctx.user.id, idempotencyKey);
  if (!row) return null;
  if (row.medicationId !== ctx.medicationId) {
    return { kind: "refused", ...KEY_REUSED };
  }
  return { kind: "existing", row, slotInstant: slotOfStoredRow(row) };
}

/**
 * Record the dose the route parsed. A repeat under a known key writes nothing
 * and is answered with the row as it stands (`replaced-outcome.ts`).
 */
export async function recordIntake(
  ctx: RecordIntakeContext,
  data: IntakeInput,
): Promise<RecordIntakeOutcome> {
  const known = await answerKnownKey(ctx, data.idempotencyKey);
  if (known) return known;
  try {
    return await recordNewIntake(ctx, data);
  } catch (err) {
    // The same key, written by a request that ran beside this one.
    const raced = isP2002(err)
      ? await answerKnownKey(ctx, data.idempotencyKey)
      : null;
    if (raced) return raced;
    throw err;
  }
}

async function recordNewIntake(
  ctx: RecordIntakeContext,
  data: IntakeInput,
): Promise<RecordIntakeOutcome> {
  const { user, medicationId: id } = ctx;
  const { scheduledFor, takenAt, skipped, idempotencyKey, doseTaken } = data;

  // The dose override documents a consumed dose, so it only
  // applies to a taken (non-skipped) write; on a skip it is silently
  // dropped (the slot consumed nothing).
  const resolvedDoseTaken = !skipped && doseTaken ? doseTaken : null;

  const site = await resolveInjectionSite(ctx, data);
  if (site.kind === "refused") return site;

  const resolvedTakenAt = skipped ? null : (takenAt ?? new Date());
  const incomingScheduledFor = scheduledFor ?? takenAt ?? new Date();

  const sameTap = await answerSameTap(ctx, data, resolvedTakenAt);
  if (sameTap) return sameTap;

  const attribution = await resolveIntakeAttribution({
    user,
    medicationId: id,
    skipped,
    scheduledFor,
    forceSlotInstant: data.forceSlotInstant,
    extraDose: data.extraDose,
    resolvedTakenAt,
    incomingScheduledFor,
  });
  if (attribution.kind === "refused") return attribution;
  const bound = await bindUnnamedTake(ctx, data, attribution);

  const write = {
    userId: user.id,
    medicationId: id,
    canonicalSlot: bound.canonicalSlot,
    attributionSource: bound.attributionSource,
    heldByAnotherDose: attribution.heldByAnotherDose,
    scheduledFor,
    skipped,
    idempotencyKey,
    resolvedTakenAt,
    incomingScheduledFor,
    intakeSource: ctx.intakeSource,
    isDelegated: ctx.isDelegated,
    resolvedInjectionSite: site.site,
    resolvedDoseTaken,
  };
  const replayed = await findReplayedIntake(write);
  if (replayed?.kind === "existing") return replayed;
  if (replayed?.kind === "alreadyTaken") {
    annotate({
      action: { name: "medication.intake.repeat_tap" },
      meta: { medication_id: id, event_id: replayed.row.id },
    });
    return replayed;
  }
  if (bound.alreadyTaken) {
    annotate({
      action: { name: "medication.intake.already_taken" },
      meta: { medication_id: id, event_id: bound.alreadyTaken.id },
    });
    return {
      kind: "alreadyTaken",
      row: bound.alreadyTaken,
      slotInstant: bound.canonicalSlot,
    };
  }

  const written = await writeIntake(write);
  if (written.kind !== "written") return written;

  await recordAfterWrite(ctx, skipped, written.event);
  startTails(ctx, skipped, written.event);

  return {
    kind: "recorded",
    event: written.event,
    slotInstant: written.slotInstant,
  };
}
