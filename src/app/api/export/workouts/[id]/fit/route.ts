/**
 * `GET /api/export/workouts/{id}/fit` — a Garmin workout's original FIT file.
 *
 * The Personal API serves the device's own upload at
 * `/download-service/files/activity/{activityId}`, the same one-member ZIP
 * Garmin Connect's "Export original" hands out. The file is fetched on demand
 * and never stored: it is large, it never changes, and Garmin keeps it as long
 * as the activity exists. The route unwraps it with the importer's own
 * container reader and answers the bare `.fit`, so what a person downloads is
 * what the import page takes back.
 *
 * Own record only: the workout is looked up by id AND the session's user, so
 * another person's id answers 404. Only a Garmin workout carries an original;
 * any other source answers 422. The download is capped at the importer's
 * upload limit, and the request shares the `export:<userId>` bucket with every
 * other export.
 */
import { NextRequest } from "next/server";
import { z } from "zod/v4";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, getClientIp, returnAllZodIssues } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { FIT_UPLOAD_MAX_BYTES, unwrapFitUpload } from "@/lib/fit/container";
import { FitImportError } from "@/lib/fit/errors";
import {
  GARMIN_PATHS,
  GarminSession,
  isGarminKeyRefusal,
  isGarminRateLimit,
} from "@/lib/garmin/client";
import { getGarminCredentials } from "@/lib/garmin/credentials";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { checkRateLimit } from "@/lib/rate-limit";

type RouteParams = { params: Promise<{ id: string }> };

const paramsSchema = z.object({ id: z.string().min(1).max(64) }).strict();

/** Garmin activity ids are numeric; anything else never reaches the path. */
const GARMIN_ACTIVITY_ID = /^\d{1,20}$/;

export const GET = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const { user } = await requireAuth();
    annotate({ action: { name: "user.export.workout_fit" } });

    const parsed = paramsSchema.safeParse(await params);
    if (!parsed.success) return returnAllZodIssues(parsed.error);
    const { id } = parsed.data;

    // The file belongs to the workouts surface: gated like the detail route.
    const gate = await requireModuleEnabled(user.id, "workouts");
    if (!gate.enabled) return gate.response;

    const rl = await checkRateLimit(`export:${user.id}`, 10, 60 * 60 * 1000);
    if (!rl.allowed) return apiError("Maximum 10 exports per hour", 429);

    const workout = await prisma.workout.findFirst({
      where: { id, userId: user.id },
      select: { source: true, externalId: true },
    });
    if (!workout) return apiError("Workout not found", 404);
    const activityId = workout.externalId;
    if (
      workout.source !== "GARMIN" ||
      !activityId ||
      !GARMIN_ACTIVITY_ID.test(activityId)
    ) {
      return apiError("This workout has no Garmin original", 422, {
        errorCode: "workout.no_garmin_file",
      });
    }

    const creds = await getGarminCredentials(user.id);
    if (!creds) {
      return apiError("Garmin is not connected", 409, {
        errorCode: "garmin.not_connected",
      });
    }
    const session = new GarminSession({
      userId: user.id,
      apiKey: creds.apiKey,
      region: creds.region,
    });

    let file: Uint8Array | null;
    try {
      file = await session.getFile(
        "activity_file",
        `${GARMIN_PATHS.activityFile}/${activityId}`,
        FIT_UPLOAD_MAX_BYTES,
      );
    } catch (error) {
      if (isGarminKeyRefusal(error)) {
        return apiError("Garmin no longer accepts the stored key", 422, {
          errorCode: "garmin.key_refused",
        });
      }
      if (isGarminRateLimit(error)) {
        return apiError("Garmin asked to slow down", 503);
      }
      return apiError("Garmin file download failed", 502);
    }
    if (!file) return apiError("Garmin returned no file", 502);

    let fit: Buffer;
    try {
      fit = unwrapFitUpload(Buffer.from(file)).fit;
    } catch (error) {
      if (error instanceof FitImportError) {
        return apiError("Garmin returned no FIT file", 502);
      }
      throw error;
    }

    await auditLog("user.export.workout_fit", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { outcome: "success", workoutId: id, bytes: fit.byteLength },
    });
    annotate({ meta: { export_outcome: "success", bytes: fit.byteLength } });

    return new Response(new Uint8Array(fit), {
      headers: {
        "Content-Type": "application/vnd.ant.fit",
        "Content-Disposition": `attachment; filename="garmin-${activityId}.fit"`,
        "Cache-Control": "private, no-store",
      },
    });
  },
);
