import { refuseUnfitPassword } from "@/lib/auth/account-refusal";
import { prisma } from "@/lib/db";
import {
  apiHandler,
  requireAdmin,
  assertRecentCookieProof,
} from "@/lib/api-handler";
import { hashPassword } from "@/lib/auth/password";
import { auditLog } from "@/lib/auth/audit";
import {
  apiSuccess,
  apiError,
  getClientIp,
  safeJson,
} from "@/lib/api-response";
import { managedProfileRefusal } from "@/lib/admin/managed-profile-refusal";
import { annotate } from "@/lib/logging/context";
import { checkRateLimit, rateLimitHeaders } from "@/lib/rate-limit";
import { destroyAllSessions } from "@/lib/auth/session";
import { revokeStepUpElevations } from "@/lib/auth/step-up";
import { NextRequest, NextResponse } from "next/server";
import { resolveServerLocale } from "@/lib/i18n/server-locale";

export const POST = apiHandler(
  async (
    request: NextRequest,
    { params }: { params: Promise<{ id: string }> },
  ) => {
    const ip = getClientIp(request);
    const rl = await checkRateLimit(`admin-reset-pw:${ip}`, 10, 60 * 1000);
    if (!rl.allowed) {
      return NextResponse.json(
        { data: null, error: "Rate limit exceeded" },
        { status: 429, headers: rateLimitHeaders(rl) },
      );
    }

    const { user, session } = await requireAdmin();
    // A fresh proof on top of the admin session: this reaches every account's
    // data, so a stolen admin session alone must not be enough.
    await assertRecentCookieProof(user, session.id);

    const { id } = await params;
    annotate({
      action: {
        name: "admin.users.reset-password",
        entity_type: "user",
        entity_id: id,
      },
    });

    const { data: body, error: jsonError } = await safeJson(request, {
      maxBytes: 64 * 1024,
    });

    if (jsonError) return jsonError;
    const { password } = body as { password?: string };

    if (!password || typeof password !== "string") {
      return apiError("Password required", 422);
    }

    const target = await prisma.user.findUnique({
      where: { id },
      select: { username: true, managedProfileAt: true },
    });
    if (!target) return apiError("User not found", 404);
    // A password would turn the profile into an account that signs in, without
    // its Guardians learning of it.
    if (target.managedProfileAt) return managedProfileRefusal();

    // The admin reads the refusal, so it is in their language.
    const locale = await resolveServerLocale({
      request,
      userLocale: user.locale ?? null,
    });
    // Too easy to guess, or known from a breach (HIBP k-anonymity).
    const unfit = await refuseUnfitPassword(
      password,
      [target.username],
      locale,
    );
    if (unfit) return unfit;

    const passwordHash = await hashPassword(password);
    await prisma.user.update({
      where: { id },
      data: { passwordHash },
    });

    // v1.30.34 — an operator-forced rotation invalidates the target's step-up
    // elevations for the same reason a self-service change does: they attest to
    // a credential that no longer exists.
    await revokeStepUpElevations(id);

    // Invalidate all sessions of the target user
    await destroyAllSessions(id);

    await auditLog("admin.user.reset-password", {
      userId: user.id,
      ipAddress: getClientIp(request),
      details: { targetUserId: id },
    });

    return apiSuccess({ success: true });
  },
);
