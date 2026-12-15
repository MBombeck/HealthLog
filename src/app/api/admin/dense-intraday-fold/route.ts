/**
 * 1.51 — the dense intraday fold as an operator setting.
 *
 *  GET /api/admin/dense-intraday-fold   the stored choice (`enabled`,
 *                                       `days`), whether
 *                                       `DENSE_INTRADAY_RETENTION_ENABLED=false`
 *                                       locks it off, whether the fold runs,
 *                                       and the per-year estimate (a count per
 *                                       dense type and year, bytes estimated,
 *                                       counted at most once an hour)
 *  PUT /api/admin/dense-intraday-fold   `{ enabled?, days? }` with days 90,
 *                                       180 or 365
 *
 * The fold jobs read the stored choice on every run
 * (`loadDenseIntradayFold`), so a write takes effect at the next fold. A
 * longer window or switching it off stops further folds; hours already
 * folded stay folded. `requireAdmin()` is cookie-only: a Bearer token, even
 * a wildcard one, is refused.
 */
import { apiHandler, requireAdmin } from "@/lib/api-handler";
import { apiSuccess, getClientIp } from "@/lib/api-response";
import { parseJsonBody } from "@/lib/api/body";
import { auditLog } from "@/lib/auth/audit";
import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import {
  readCachedDenseIntradayFoldEstimate,
  readDenseIntradayFoldEstimate,
} from "@/lib/admin/dense-intraday-fold-estimate";
import { loadDenseIntradayFold } from "@/lib/measurements/dense-intraday-fold-setting";
import {
  denseIntradayFoldUpdateSchema,
  type DenseIntradayFoldState,
} from "@/lib/validations/dense-intraday-fold";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  await requireAdmin();
  const [policy, estimate] = await Promise.all([
    loadDenseIntradayFold(),
    readCachedDenseIntradayFoldEstimate(() =>
      readDenseIntradayFoldEstimate(prisma),
    ),
  ]);
  annotate({
    action: { name: "admin.dense_intraday_fold.get" },
    meta: {
      fold_active: policy.active,
      fold_days: policy.days,
      fold_locked_by_env: policy.lockedByEnv,
      fold_estimate_available: estimate !== null,
    },
  });
  const state: DenseIntradayFoldState = { ...policy, estimate };
  return apiSuccess(state);
});

export const PUT = apiHandler(async (request: Request) => {
  const { user } = await requireAdmin();
  annotate({ action: { name: "admin.dense_intraday_fold.update" } });

  const parsed = await parseJsonBody(request, denseIntradayFoldUpdateSchema, {
    maxBytes: 1024,
  });
  if (!parsed.ok) return parsed.error;

  // Field by field from the parsed body, never a spread of it.
  const data: {
    denseIntradayFoldEnabled?: boolean;
    denseIntradayFoldDays?: number;
  } = {};
  if (parsed.data.enabled !== undefined) {
    data.denseIntradayFoldEnabled = parsed.data.enabled;
  }
  if (parsed.data.days !== undefined) {
    data.denseIntradayFoldDays = parsed.data.days;
  }
  await prisma.appSettings.upsert({
    where: { id: "singleton" },
    update: data,
    create: { id: "singleton", ...data },
  });
  const policy = await loadDenseIntradayFold();

  await auditLog("admin.dense-intraday-fold.update", {
    userId: user.id,
    ipAddress: getClientIp(request),
    details: { enabled: policy.enabled, days: policy.days },
  });
  annotate({
    meta: {
      fold_active: policy.active,
      fold_days: policy.days,
      fold_locked_by_env: policy.lockedByEnv,
    },
  });
  const state: DenseIntradayFoldState = { ...policy, estimate: null };
  return apiSuccess(state);
});
