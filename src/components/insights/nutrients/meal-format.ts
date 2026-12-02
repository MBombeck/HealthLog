/**
 * How a meal reads on one row (#1116): its name, or its meal type when the
 * tracker sent none, over one compact line of energy and protein. Shared by
 * the nutrients page and the day view, so the two rows say the same.
 */
import type { MealType } from "@/lib/nutrition/meals/shared";
import { isMealType } from "@/lib/nutrition/meals/shared";

type Translate = (
  key: string,
  params?: Record<string, string | number>,
) => string;

export function mealTypeLabel(type: MealType, t: Translate): string {
  return t(`nutrients.meals.type.${type}`);
}

/** The row title: the meal's own name, else its type. */
export function mealTitle(
  name: string | null,
  type: MealType,
  t: Translate,
): string {
  return name?.trim() ? name : mealTypeLabel(type, t);
}

/**
 * The row's meta line: the meal type when the title is a name (and the type
 * is known), then energy and protein. Null when nothing is left to say.
 */
export function mealMeta(
  input: {
    named: boolean;
    type: MealType;
    kcal: number | null;
    protein: number | null;
  },
  t: Translate,
  integer: (value: number) => string,
): string | null {
  const parts: string[] = [];
  if (input.named && input.type !== "unknown") {
    parts.push(mealTypeLabel(input.type, t));
  }
  if (input.kcal !== null) {
    parts.push(t("nutrients.meals.kcal", { value: integer(input.kcal) }));
  }
  if (input.protein !== null) {
    parts.push(t("nutrients.meals.protein", { value: integer(input.protein) }));
  }
  return parts.length > 0 ? parts.join(", ") : null;
}

/** The day event's `meta` code (`<mealType> <kcal> <protein>`), parsed. */
export function parseMealEventMeta(meta: string): {
  type: MealType;
  kcal: number | null;
  protein: number | null;
} {
  const [type, kcal, protein] = meta.split(" ");
  const num = (v: string | undefined) => {
    if (!v || v === "-") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    type: isMealType(type) ? type : "unknown",
    kcal: num(kcal),
    protein: num(protein),
  };
}
