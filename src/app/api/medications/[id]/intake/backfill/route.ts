/**
 * Log past doses of one medication over a range of days.
 *
 *   GET  ?from=YYYY-MM-DD&to=YYYY-MM-DD  the open scheduled doses of the
 *        range and what they would take from stock (the preview);
 *   POST { from, to }                    records each of them as taken at
 *        its scheduled time.
 *
 * Both read the open doses on the server (`backfill-doses.ts`): the client
 * names days, never doses. A dose already taken or skipped is not open, so a
 * repeated POST records nothing twice. The owner rule (`requireAuth()`): the
 * owner, or the guardian of a managed profile; an adult's delegate is
 * refused, since a range of doses is a bulk write in the owner's history. A
 * medication of another record answers 404.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { parseJsonBody } from "@/lib/api/body";
import {
  apiError,
  apiSuccess,
  getClientIp,
  returnAllZodIssues,
} from "@/lib/api-response";
import { withIdempotency } from "@/lib/idempotency";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { assertMedicationTakesIntake } from "@/lib/medications/route-guards";
import {
  backfillRangeRefusal,
  BACKFILL_MAX_DAYS,
  planBackfill,
  recordBackfill,
  type BackfillRange,
} from "@/lib/medications/backfill-doses";
import { medicationBackfillRangeSchema } from "@/lib/validations/medication-backfill";
import { DEFAULT_TIMEZONE, userDayKey } from "@/lib/tz/format";

type RouteParams = { params: Promise<{ id: string }> };

const RATE_LIMIT = 30;
const RATE_WINDOW_MS = 60_000;

const REFUSAL_MESSAGES = {
  "backfill.range.order": "`to` must be on or after `from`",
  "backfill.range.future": "The range may not end after today",
  "backfill.range.too_long": `The range may span at most ${BACKFILL_MAX_DAYS} days`,
} as const;

type ParsedRange =
  { ok: true; data: BackfillRange } | { ok: false; error: Response };

/** The checks both methods share; a Response is the refusal. */
async function admit(
  params: RouteParams["params"],
  readRange: () => Promise<ParsedRange>,
) {
  const { user, actor, authMethod } = await requireAuth();
  const rl = await checkRateLimit(
    `medication-intake-backfill:${actor.id}`,
    RATE_LIMIT,
    RATE_WINDOW_MS,
  );
  if (!rl.allowed) {
    return apiError("Too many requests", 429, {
      headers: rateLimitHeaders(rl),
    });
  }
  const { id } = await params;
  const guard = await assertMedicationTakesIntake(id, user.id);
  if (guard) return guard;

  const parsed = await readRange();
  if (!parsed.ok) return parsed.error;
  const userTz = user.timezone || DEFAULT_TIMEZONE;
  const now = new Date();
  const range = parsed.data;
  const refusal = backfillRangeRefusal(range, userDayKey(now, userTz));
  if (refusal) {
    return apiError(REFUSAL_MESSAGES[refusal], 422, { errorCode: refusal });
  }
  return { user, authMethod, id, userTz, now, range };
}

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const sp = request.nextUrl.searchParams;
    const admitted = await admit(params, async () => {
      const parsed = medicationBackfillRangeSchema.safeParse({
        from: sp.get("from") ?? undefined,
        to: sp.get("to") ?? undefined,
      });
      return parsed.success
        ? { ok: true, data: parsed.data }
        : { ok: false, error: returnAllZodIssues(parsed.error, 422) };
    });
    if (admitted instanceof Response) return admitted;
    const { user, id, userTz, now, range } = admitted;

    const plan = await planBackfill({
      userId: user.id,
      userTz,
      medicationId: id,
      range,
      now,
    });
    if (!plan) return apiError("Medication not found", 404);
    return apiSuccess({
      from: range.from,
      to: range.to,
      count: plan.slots.length,
      stockUnits: plan.stockUnits,
      slots: plan.slots.map((at) => ({
        slotInstant: at.toISOString(),
        dayKey: userDayKey(at, userTz),
      })),
    });
  },
);

async function postBackfill(request: NextRequest, { params }: RouteParams) {
  const admitted = await admit(params, () =>
    parseJsonBody(request, medicationBackfillRangeSchema, {
      maxBytes: 4 * 1024,
      action: "medication.intake.backfill.validation-failed",
      countIssues: true,
    }),
  );
  if (admitted instanceof Response) return admitted;
  const { user, authMethod, id, userTz, now, range } = admitted;

  const outcome = await recordBackfill(
    {
      user: { id: user.id, timezone: userTz },
      medicationId: id,
      intakeSource: authMethod === "bearer" ? "API" : "WEB",
      ipAddress: getClientIp(request),
      originDeviceToken: request.headers.get("x-device-id"),
    },
    range,
    now,
  );
  if (!outcome) return apiError("Medication not found", 404);
  return apiSuccess({
    from: range.from,
    to: range.to,
    recorded: outcome.recorded,
    alreadyTaken: outcome.alreadyTaken,
    slots: outcome.slots.map((at) => at.toISOString()),
  });
}

export const POST = apiHandler(
  withIdempotency<[NextRequest, RouteParams]>(postBackfill),
);
