/**
 * `GET /api/workouts/{id}/fit` — the original activity file from Garmin.
 *
 * The Personal API serves the device's own upload at
 * `/download-service/files/activity/{activityId}`, as a zip that holds the
 * `.fit`. Fetched on demand rather than stored: the file is large, it never
 * changes, and Garmin keeps it as long as the activity exists.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { prisma } from "@/lib/db";
import { GarminSession, isGarminKeyRefusal } from "@/lib/garmin/client";
import { getGarminCredentials } from "@/lib/garmin/credentials";
import { requireModuleEnabled } from "@/lib/modules/gate";

type RouteParams = { params: Promise<{ id: string }> };

export const GET = apiHandler(
  async (_request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireAuth();
    const { id } = await params;

    // The file belongs to the workouts surface: gate it like the detail route.
    const gate = await requireModuleEnabled(user.id, "workouts");
    if (!gate.enabled) return gate.response;

    const workout = await prisma.workout.findFirst({
      where: { id, userId: user.id },
      select: { source: true, externalId: true },
    });
    if (!workout) return apiError("Workout not found", 404);
    if (workout.source !== "GARMIN" || !workout.externalId) {
      return apiError("This workout has no Garmin original", 422, {
        errorCode: "workout.no_garmin_file",
      });
    }

    const creds = await getGarminCredentials(user.id);
    if (!creds)
      return apiError("Garmin is not connected", 409, {
        errorCode: "garmin.not_connected",
      });

    const session = new GarminSession({
      userId: user.id,
      apiKey: creds.apiKey,
      region: creds.region,
    });

    try {
      const bytes = await session.getFile(
        "activityDownload",
        `/download-service/files/activity/${workout.externalId}`,
        32 * 1024 * 1024,
      );
      if (!bytes) return apiError("Garmin returned no file", 502);
      annotate({ action: { name: "workout.fit_download" } });
      return new Response(bytes.slice().buffer as ArrayBuffer, {
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="garmin-${workout.externalId}.zip"`,
          "Content-Length": String(bytes.byteLength),
          "Cache-Control": "private, no-store",
        },
      });
    } catch (error) {
      if (isGarminKeyRefusal(error)) {
        return apiError("Garmin no longer accepts the stored key", 422, {
          errorCode: "garmin.key_refused",
        });
      }
      return apiError("Garmin file download failed", 502);
    }
  },
);
