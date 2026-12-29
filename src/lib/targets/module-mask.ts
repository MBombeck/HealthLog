/**
 * The targets answer without the goals of modules the record has switched
 * off. Applied per request, after the cache, because switching a module does
 * not clear the cached body; the page summary counts the goals, so it is
 * built again from the ones that are left.
 */
import { isSurfaceVisible, isVitalVisible } from "@/lib/modules/surface";
import type { ModuleKey } from "@/lib/modules/registry";
import type { buildTargetsResponse } from "./build-response";
import { buildTargetPageSummary } from "./summary-builder";

type TargetsBody = Awaited<ReturnType<typeof buildTargetsResponse>>;

function isGoalVisible(
  type: string,
  modules: Partial<Record<ModuleKey, boolean>>,
): boolean {
  if (type === "MEDICATION_COMPLIANCE") {
    return isSurfaceVisible("nav:/medications", modules);
  }
  if (type.startsWith("MOOD_")) return isVitalVisible("MOOD_ENTRY", modules);
  // One goal per meal context, all of them glucose.
  if (type.startsWith("BLOOD_GLUCOSE")) {
    return isVitalVisible("BLOOD_GLUCOSE", modules);
  }
  return isVitalVisible(type, modules);
}

export function targetsForModules(
  body: TargetsBody,
  modules: Partial<Record<ModuleKey, boolean>>,
): TargetsBody {
  const targets = body.targets.filter((t) => isGoalVisible(t.type, modules));
  if (targets.length === body.targets.length) return body;
  return { ...body, targets, pageSummary: buildTargetPageSummary(targets) };
}
