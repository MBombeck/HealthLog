/**
 * Which ask-only categories a client knows, read from the header it names
 * them in. Pure, so the ask policy and the layout save read one rule.
 */
import {
  ASK_ONLY_CATEGORIES,
  type HeroItemKind,
} from "@/lib/daily/priority-item";

/**
 * The request header a native client names the ask-only categories it knows
 * in (`feature_offer`, `sleep_rating`, comma-separated).
 */
export const HERO_ITEM_KINDS_HEADER = "x-healthlog-hero-item-kinds";

/**
 * The `enabledHeroItemKinds` entries a save may not change: on a Bearer
 * write, every ask-only category the client did not name in
 * {@link HERO_ITEM_KINDS_HEADER}. App builds before 1.1 write back only the
 * rail kinds they know, so a list without `feature_offer` from them says
 * nothing about the switch; its stored state stays. The web (cookie) always
 * knows every kind, and a client that declares the category owns it.
 */
export function heldHeroItemKinds(
  authMethod: "cookie" | "bearer",
  declared: string | null,
): HeroItemKind[] {
  if (authMethod === "cookie") return [];
  const named = new Set(
    (declared ?? "").split(",").map((entry) => entry.trim()),
  );
  return ASK_ONLY_CATEGORIES.filter((kind) => !named.has(kind));
}
