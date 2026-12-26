/**
 * Which ask-only categories a client knows, read from the header it names
 * them in. Pure, so the ask policy and the layout save read one rule.
 */
import {
  ASK_ONLY_CATEGORIES,
  type HeroItemKind,
} from "@/lib/daily/priority-item";

/**
 * The request header a native client names what it knows in, comma-separated:
 * the ask-only categories (`feature_offer`, `sleep_rating`) and, since 1.51,
 * the feature keys of the newer names it can show (`http/newer-names.ts`).
 */
export const HERO_ITEM_KINDS_HEADER = "x-healthlog-hero-item-kinds";

/** The names a client put into {@link HERO_ITEM_KINDS_HEADER}. */
export function namedByClient(declared: string | null): ReadonlySet<string> {
  return new Set((declared ?? "").split(",").map((entry) => entry.trim()));
}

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
  const named = namedByClient(declared);
  return ASK_ONLY_CATEGORIES.filter((kind) => !named.has(kind));
}
