/**
 * `GET /api/nutrition/meals?from&to` — the meals of a window (#1116), oldest
 * first, deleted ones left out, and of each day only the meals its total
 * counts (`readShownMeals`). Default window: the last 7 days; at most 93.
 *
 * Read on the measurements section of a shared record, the nutrient reads'
 * rule, and behind the opt-in `nutrients` module.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { readShownMeals } from "@/lib/nutrition/meals/read";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import { mealListQuerySchema } from "@/lib/validations/nutrition-meals";

export const dynamic = "force-dynamic";

const DEFAULT_DAYS = 7;

export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireRecordAuth("read", "measurements");

  const gate = await requireModuleEnabled(user.id, "nutrients");
  if (!gate.enabled) return gate.response;

  const parsed = mealListQuerySchema.safeParse({
    from: request.nextUrl.searchParams.get("from") ?? undefined,
    to: request.nextUrl.searchParams.get("to") ?? undefined,
  });
  if (!parsed.success) {
    return returnAllZodIssues(parsed.error, 422, {
      errorCode: "nutrition.meals.list.invalid",
    });
  }
  const to = parsed.data.to ? new Date(parsed.data.to) : new Date();
  const from = parsed.data.from
    ? new Date(parsed.data.from)
    : new Date(to.getTime() - DEFAULT_DAYS * 86_400_000);

  const meals = await readShownMeals(
    prisma,
    user.id,
    await resolveUserTimezone(user.id),
    { from, to, take: 2000 },
  );
  annotate({
    action: { name: "nutrition.meals.list" },
    meta: { count: meals.length },
  });
  return apiSuccess({ meals });
});
