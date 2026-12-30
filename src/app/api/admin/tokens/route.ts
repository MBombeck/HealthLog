import { prisma } from "@/lib/db";
import { apiHandler, requireAdmin } from "@/lib/api-handler";
import { tokenState } from "@/lib/auth/token-state";
import { apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { tokenNameForAdmin } from "@/lib/medications/endpoint-token-name";

export const dynamic = "force-dynamic";

export const GET = apiHandler(async () => {
  await requireAdmin();
  annotate({ action: { name: "admin.tokens.list" } });

  const tokens = await prisma.apiToken.findMany({
    select: {
      id: true,
      name: true,
      permissions: true,
      lastUsedAt: true,
      expiresAt: true,
      createdAt: true,
      revoked: true,
      user: {
        select: { id: true, username: true },
      },
    },
    orderBy: { createdAt: "desc" },
  });

  return apiSuccess(
    tokens.map((token) => ({
      ...token,
      name: tokenNameForAdmin(token.name),
      state: tokenState(token),
    })),
  );
});
