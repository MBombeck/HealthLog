"use client";

import dynamic from "next/dynamic";

/** The nutrient sheets, mounted while open: they load with their first open. */
export const MealSheet = dynamic(
  () => import("./meal-sheet").then((m) => m.MealSheet),
  { ssr: false },
);

export const NutrientTargetSheet = dynamic(
  () => import("./nutrient-target-sheet").then((m) => m.NutrientTargetSheet),
  { ssr: false },
);
