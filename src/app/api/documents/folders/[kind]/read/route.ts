/**
 * `POST /api/documents/folders/{kind}/read` (#1617) — read the folder now,
 * whatever its schedule. The folder is marked due (and resumed, when it was
 * paused) and one job goes to the scheduled read's queue, so no download runs
 * in the request; the card follows the outcome through
 * `GET /api/documents/folders`.
 */
import type { NextRequest } from "next/server";

import { apiHandler, HttpError, requireSelfAuth } from "@/lib/api-handler";
import { apiError, apiSuccess, getClientIp } from "@/lib/api-response";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import {
  admitFolderCaller,
  folderKindParam,
} from "@/lib/documents/folders/route-support";
import { getGlobalBoss } from "@/lib/jobs/boss-instance";
import { DOCUMENT_FOLDER_READ_QUEUE } from "@/lib/jobs/registry/maintenance-file-imports";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type RouteParams = { params: Promise<{ kind: string }> };

export const POST = apiHandler(
  async (request: NextRequest, { params }: RouteParams) => {
    const auth = await requireSelfAuth();
    const kind = await folderKindParam(params);
    if (kind instanceof Response) return kind;
    const refused = await admitFolderCaller(auth, kind);
    if (refused) return refused;
    annotate({ action: { name: "documents.folders.read" }, meta: { kind } });
    const rl = await checkRateLimit(
      `documents-folder-read:${auth.user.id}`,
      6,
      60 * 60 * 1000,
    );
    if (!rl.allowed) {
      return apiError("Too many reads, try again later", 429, {
        errorCode: "documents.folders.rate_limited",
      });
    }
    // Checked before anything is written: a refusal leaves a paused folder
    // paused.
    const boss = getGlobalBoss();
    if (!boss) throw new HttpError(503, "Background worker is not running");
    const { count } = await prisma.documentFolderSource.updateMany({
      where: { userId: auth.user.id, kind },
      data: { nextAttemptAt: new Date(), enabled: true },
    });
    if (count === 0) {
      return apiError("No folder is set up", 404, {
        errorCode: "documents.folders.notConfigured",
      });
    }
    await boss.send(DOCUMENT_FOLDER_READ_QUEUE, {});
    await auditLog("documents.folders.read", {
      userId: auth.user.id,
      ipAddress: getClientIp(request),
      details: { kind },
    });
    return apiSuccess({ queued: true }, 202);
  },
);
