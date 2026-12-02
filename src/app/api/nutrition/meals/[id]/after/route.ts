/**
 * `GET /api/nutrition/meals/{id}/after?hours=3` — the after-meal view
 * (#1116): heart rate, glucose and logged symptoms in the window after a meal
 * against the 30 minutes before it. Read-only, computed on the server, no
 * model involved. Owner-scoped: another account's meal is a 404.
 */
import { NextRequest } from "next/server";

import { prisma } from "@/lib/db";
import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { readMealAfterView } from "@/lib/nutrition/meals/after";
import { actingDomainVisibility } from "@/lib/sharing/acting-domains";
import { MEAL_DTO_SELECT, toMealDTO } from "@/lib/nutrition/meals/read";
import { mealAfterQuerySchema } from "@/lib/validations/nutrition-meals";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user, grantId } = await requireRecordAuth("read", "measurements");
    const gate = await requireModuleEnabled(user.id, "nutrients");
    if (!gate.enabled) return gate.response;
    const { id } = await params;

    const parsed = mealAfterQuerySchema.safeParse({
      hours: request.nextUrl.searchParams.get("hours") ?? undefined,
    });
    if (!parsed.success) {
      return returnAllZodIssues(parsed.error, 422, {
        errorCode: "nutrition.meals.after.invalid",
      });
    }

    const meal = await prisma.mealEntry.findFirst({
      where: { id, userId: user.id, deletedAt: null },
      select: MEAL_DTO_SELECT,
    });
    if (!meal) {
      return apiError("Meal not found", 404, {
        errorCode: "nutrition.meals.notFound",
      });
    }
    const owner = await prisma.user.findUnique({
      where: { id: user.id },
      select: { glucoseUnit: true },
    });

    const view = await readMealAfterView(prisma, {
      userId: user.id,
      meal: toMealDTO(meal),
      hours: parsed.data.hours,
      glucoseUnitPreference: owner?.glucoseUnit ?? null,
      // Symptoms are the illness section's: a grant that does not open it
      // sees the readings and no symptom, as every symptom route answers.
      symptomsVisible: (await actingDomainVisibility(prisma, grantId))(
        "illness",
      ),
    });
    annotate({
      action: {
        name: "nutrition.meals.after.read",
        entity_type: "meal-entry",
        entity_id: id,
      },
      meta: {
        hours: parsed.data.hours,
        heart_rate_points: view.heartRate?.points.length ?? 0,
        glucose_points: view.glucose?.points.length ?? 0,
        symptoms: view.symptoms.length,
      },
    });
    return apiSuccess(view);
  },
);
