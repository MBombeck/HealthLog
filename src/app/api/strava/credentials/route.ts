import { prisma } from "@/lib/db";
import { apiHandler, requireAuth } from "@/lib/api-handler";
import {
  apiSuccess,
  apiValidationError,
  safeJson,
  sanitiseZodIssues,
} from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { auditLog } from "@/lib/auth/audit";
import { disconnectBeforeCredentialDelete } from "@/lib/integrations/oauth-kit/disconnect";
import { markDisconnected } from "@/lib/integrations/status";
import {
  storeStravaClientCredentials,
  clearStravaClientCredentials,
  STRAVA_DISCONNECTED,
} from "@/lib/strava/credentials";
import { stravaCredentialsSchema } from "@/lib/validations/strava";
import { NextRequest } from "next/server";
import { z } from "zod/v4";

/**
 * v1.28.x — per-user Strava BYO-key credentials.
 *
 * Whether the user has their own Strava client id/secret stored. The
 * connect/callback/status routes resolve credentials DB-first then env, so an
 * unset pair simply falls back to the shared env app.
 */
export const GET = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "strava.credentials.get" } });

  const dbUser = await prisma.user.findUnique({
    where: { id: user.id },
    select: {
      stravaClientIdEncrypted: true,
      stravaClientSecretEncrypted: true,
    },
  });

  return apiSuccess({
    hasCredentials:
      !!dbUser?.stravaClientIdEncrypted &&
      !!dbUser?.stravaClientSecretEncrypted,
  });
});

/**
 * Save Strava OAuth client credentials (encrypted at rest).
 */
export const PUT = apiHandler(async (request: NextRequest) => {
  const { user } = await requireAuth();
  annotate({ action: { name: "strava.credentials.update" } });

  const { data: body, error: jsonError } = await safeJson(request, {
    maxBytes: 64 * 1024,
  });
  if (jsonError) return jsonError;

  const result = z.safeParse(stravaCredentialsSchema, body);
  if (!result.success) {
    return apiValidationError(
      "Client ID and Client Secret are required",
      sanitiseZodIssues(result.error.issues),
      422,
    );
  }

  await storeStravaClientCredentials(
    user.id,
    result.data.clientId,
    result.data.clientSecret,
  );

  return apiSuccess({ updated: true });
});

/**
 * Delete Strava credentials and the active connection.
 *
 * Strava is told first, through the same disconnect as
 * `POST /api/strava/disconnect`: once the token is gone, HealthLog could never
 * end its authorisation there. The teardown below then runs in every case, so
 * a grant that could not be read, or a pair that was never connected, is
 * cleared, audited and parked at `disconnected` as well.
 */
export const DELETE = apiHandler(async () => {
  const { user } = await requireAuth();
  annotate({ action: { name: "strava.credentials.delete" } });

  await disconnectBeforeCredentialDelete("strava", user.id);
  await prisma.user.update({
    where: { id: user.id },
    data: STRAVA_DISCONNECTED,
  });
  await clearStravaClientCredentials(user.id);

  await auditLog("strava.credentials.delete", { userId: user.id });
  await markDisconnected(user.id, "strava");

  return apiSuccess({ deleted: true });
});
