/**
 * `DELETE /api/environment/homes/[id]` — remove a saved home (#1759).
 *
 * Only a home that is not active: the active one answers 409, switch first.
 * The days the home counted for keep their own sealed copy of the place, so
 * removing it changes no stored day and no future refresh of one. An unknown
 * id and another account's id are the same 404. Module-gated.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireAuth } from "@/lib/api-handler";
import { apiError, apiSuccess } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { removeHome } from "@/lib/environment/homes";

export const DELETE = apiHandler(
  async (_request: NextRequest, ctx: { params: Promise<{ id: string }> }) => {
    const { user } = await requireAuth();

    const gate = await requireModuleEnabled(user.id, "environment");
    if (!gate.enabled) return gate.response;

    const { id } = await ctx.params;
    const outcome = await removeHome(user.id, id);
    annotate({
      action: {
        name: "environment.home.delete",
        entity_type: "environment_home",
        entity_id: id,
      },
      meta: { outcome },
    });
    if (outcome === "not_found") {
      return apiError("Home not found", 404, {
        errorCode: "environment.home.not_found",
      });
    }
    if (outcome === "active") {
      return apiError(
        "The active home cannot be removed. Switch to another home first.",
        409,
        { errorCode: "environment.home.active" },
      );
    }
    return apiSuccess({ deleted: true });
  },
);
