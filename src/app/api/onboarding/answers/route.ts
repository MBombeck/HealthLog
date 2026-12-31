/**
 * v1.39 — `PATCH /api/onboarding/answers`.
 *
 * One step at a time, saved the moment it is answered, so leaving the flow and
 * coming back resumes where it stopped (design spec §Principles 4). The body
 * names the step and either its answer or a deliberate skip; the union in
 * `src/lib/validations/onboarding-needs.ts` is what makes "skipped, and here is
 * the answer anyway" unrepresentable.
 *
 * Idempotent: the state is computed by a pure function from the stored row and
 * the body, so sending the same step twice writes the same value twice and the
 * second write changes nothing a reader can see. The one instant that could
 * drift — the first-result completion stamp — is kept from the existing row
 * rather than re-taken.
 *
 * `requireAuth()` rather than `requireRecordAuth`: this route writes the
 * CALLER's own record and refuses outright while the session is acting on
 * somebody else's (403 `sharing.not_permitted`), at every grant level. The
 * storage is keyed by record so a guardian running a managed profile's setup
 * has a row to write, but the route into it belongs with the rest of the
 * managed-record configuration (#939 / C2), not here — a delegable declaration
 * is a reviewed entry in the sharing surface guard, not a default.
 */
import type { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import type { Prisma } from "@/generated/prisma/client";
import { prisma, toJson } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  afterIdentityFieldsChanged,
  writeUserTimezone,
} from "@/lib/auth/identity-change";
import {
  confirmWhenNothingOwed,
  refuseManagedRecord,
} from "@/lib/onboarding/confirm";
import { loadOnboardingOffers } from "@/lib/onboarding/load-offers";
import { applyOnboardingAnswer } from "@/lib/onboarding/needs-apply";
import { readHeldUnitPreferences } from "@/lib/onboarding/needs";
import {
  ONBOARDING_RECORD_SELECT,
  readOnboardingRecordState,
  toOnboardingStateDto,
} from "@/lib/onboarding/needs-store";
import { checkRateLimit } from "@/lib/rate-limit";
import { sourcesOffered } from "@/lib/onboarding/sources-offered";
import { computePlan, parsePinnedPlan } from "@/lib/onboarding/wizard-steps";
import { onboardingAnswerSchema } from "@/lib/validations/onboarding-needs";
import { isDemoMode } from "@/lib/demo-mode";

export const dynamic = "force-dynamic";

const RATE_LIMIT = 120;
const RATE_WINDOW_MS = 10 * 60 * 1000;

export const PATCH = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "onboarding.needs.save" } });

  const rl = await checkRateLimit(
    `onboarding-answers:${user.id}`,
    RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!rl.allowed) {
    annotate({
      action: { name: "onboarding.needs.save" },
      meta: { outcome: "rate_limited" },
    });
    return apiError("Too many onboarding writes, try again later", 429, {
      errorCode: "onboarding.answers.rateLimited",
    });
  }

  const parsed = await parseJsonBody(request, onboardingAnswerSchema, {
    maxBytes: 16 * 1024,
    action: "onboarding.needs.save",
    meta: { outcome: "validation_failed" },
    errorCode: "onboarding.answers.invalid",
  });
  if (!parsed.ok) return parsed.error;
  const answer = parsed.data;

  // Checked BEFORE anything is written, as the completion route does: a
  // refused record leaves the flow exactly where it was.
  const managedRecordId =
    answer.step === "confirm" ? (answer.managedRecordId ?? null) : null;
  if (managedRecordId !== null) {
    const refusal = await refuseManagedRecord(user.id, managedRecordId);
    if (refusal) return refusal;
  }

  const existing = await prisma.onboardingRecord.findUnique({
    where: { userId: user.id },
    select: { ...ONBOARDING_RECORD_SELECT, planJson: true },
  });
  const next = applyOnboardingAnswer(
    readOnboardingRecordState(existing),
    answer,
    new Date(),
  );

  // The unit answers are the one step whose consequence lives outside this
  // table: `User.glucoseUnit` and `User.unitPreference` are what every display
  // surface already reads, so the flow writes them rather than inventing a
  // second source of truth. What is kept beside them in `needs.units` is the
  // answer as given, so a restart can show it back without re-deriving it from
  // a column Settings may have changed since.
  //
  // 1.49 adds the region half of the same screen, the time zone and the
  // medicine registry, under the same rule: the columns every reader uses are
  // written, the answer is kept beside them, and the audit rows carry the
  // event names of their own settings routes.
  const unitData: {
    glucoseUnit?: string;
    unitPreference?: string;
    timezone?: string;
    medicineRegistry?: string;
  } = {};
  if (answer.step === "units" && answer.status !== "skipped") {
    if (answer.units.glucoseUnit) {
      unitData.glucoseUnit = answer.units.glucoseUnit;
    }
    if (answer.units.unitPreference) {
      unitData.unitPreference = answer.units.unitPreference;
    }
    if (answer.units.timezone) {
      unitData.timezone = answer.units.timezone;
    }
    if (answer.units.medicineRegistry) {
      unitData.medicineRegistry = answer.units.medicineRegistry;
    }
  }

  // 1.50 — the answer to "who" pins the flow's segments, so the stepper's
  // count holds for the rest of the flow. Not on a demo deploy, whose one
  // account every visitor shares.
  const offers = await loadOnboardingOffers(user.id);
  const plan =
    answer.step === "who" && !isDemoMode()
      ? computePlan(
          answer.recordTarget,
          offers.ai,
          await sourcesOffered(user, request.headers.get("origin")),
        )
      : null;

  const record = {
    where: { userId: user.id },
    // Field-by-field, never a spread of the parsed body: the three columns are
    // the pure function's output, and nothing the client sent reaches Prisma
    // without passing through it.
    create: {
      userId: user.id,
      needsJson: toJson(next.needs),
      stepsJson: toJson(next.steps),
      firstResultJson: next.firstResult ? toJson(next.firstResult) : undefined,
      ...(plan ? { planJson: toJson(plan) } : {}),
    },
    update: {
      needsJson: toJson(next.needs),
      stepsJson: toJson(next.steps),
      ...(next.firstResult
        ? { firstResultJson: toJson(next.firstResult) }
        : {}),
      ...(plan ? { planJson: toJson(plan) } : {}),
    },
    select: ONBOARDING_RECORD_SELECT,
  } satisfies Prisma.OnboardingRecordUpsertArgs;

  // One transaction, because the two writes are one answer: a failure between
  // them would leave the display columns changed with no record of the answer
  // that changed them.
  const write = async (tx: Prisma.TransactionClient) => {
    if (Object.keys(unitData).length > 0) {
      await tx.user.update({ where: { id: user.id }, data: unitData });
    }
    return tx.onboardingRecord.upsert(record);
  };
  const written = await (unitData.timezone === undefined
    ? prisma.$transaction(write)
    : writeUserTimezone(user.id, write));

  // The zone feeds caches and day grids keyed by the local day; the same
  // refresh every writer of the zone runs, after the write it follows.
  const timezoneChanged =
    unitData.timezone !== undefined && unitData.timezone !== user.timezone;
  if (timezoneChanged) {
    await afterIdentityFieldsChanged(user.id, {
      anthropometrics: false,
      timezone: true,
    });
  }

  const held = readHeldUnitPreferences({
    glucoseUnit: unitData.glucoseUnit ?? user.glucoseUnit,
    unitPreference: unitData.unitPreference ?? user.unitPreference,
  });

  await auditRegionWrites(request, user, unitData, timezoneChanged);

  annotate({
    action: { name: "onboarding.needs.save" },
    meta: {
      step: answer.step,
      status: answer.status === "skipped" ? "skipped" : "done",
    },
  });

  // 1.50 — the last owed screen confirms the flow on the server: the
  // questions this flow does not show are passed, the account is stamped and
  // the module map derived, so no client orchestrates a separate confirm.
  const confirmed = await confirmWhenNothingOwed({
    userId: user.id,
    accountStamped: user.onboardingCompletedAt != null,
    held,
    plan: isDemoMode()
      ? ["you"]
      : (plan ?? parsePinnedPlan(existing?.planJson ?? null)),
    request,
    managedRecordId,
  });

  return apiSuccess({
    onboarding: confirmed ?? toOnboardingStateDto(written, held, offers),
  });
});

/**
 * The audit rows of the region and unit columns the answer wrote. Each column
 * has a dedicated settings route that writes one, and the trail should not
 * depend on which surface the person changed it from: same event names, so
 * the activity panel groups them.
 */
async function auditRegionWrites(
  request: NextRequest,
  user: {
    id: string;
    glucoseUnit: string | null;
    unitPreference: string | null;
    timezone: string | null;
    medicineRegistry: string | null;
  },
  unitData: {
    glucoseUnit?: string;
    unitPreference?: string;
    timezone?: string;
    medicineRegistry?: string;
  },
  timezoneChanged: boolean,
): Promise<void> {
  if (unitData.glucoseUnit !== undefined) {
    await auditLog("user.glucose-unit.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        previous: user.glucoseUnit,
        next: unitData.glucoseUnit,
        source: "onboarding",
      },
    });
  }
  if (unitData.unitPreference !== undefined) {
    await auditLog("user.unit-preference.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        previous: user.unitPreference,
        next: unitData.unitPreference,
        source: "onboarding",
      },
    });
  }

  if (timezoneChanged) {
    await auditLog("user.timezone.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        previous: user.timezone,
        next: unitData.timezone,
        source: "onboarding",
      },
    });
  }
  if (
    unitData.medicineRegistry !== undefined &&
    unitData.medicineRegistry !== user.medicineRegistry
  ) {
    await auditLog("user.medicine-registry.update", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: {
        previous: user.medicineRegistry,
        next: unitData.medicineRegistry,
        source: "onboarding",
      },
    });
  }
}
