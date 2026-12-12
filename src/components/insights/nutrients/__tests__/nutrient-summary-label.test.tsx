import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

import { I18nProvider } from "@/lib/i18n/context";
import type { MessageBundle } from "@/lib/i18n/load-locale";
import type { NutrientCode } from "@/lib/nutrients/catalog";

import { useNutrientSummaryLabel } from "../nutrient-series";
import de from "../../../../../messages/de.json";
import en from "../../../../../messages/en.json";
import type {
  EffectiveNutrientTargetDto,
  NutrientPeriodSummaryDto,
} from "../types";

function summary(
  over: Partial<NutrientPeriodSummaryDto>,
): NutrientPeriodSummaryDto {
  return {
    mean: 10,
    loggedDays: 20,
    coverageDays: 25,
    percent: null,
    percentOf: null,
    daysAboveLimit: null,
    daysAboveUpperLimit: null,
    daysWithIntake: 20,
    ...over,
  };
}

function Label(props: {
  code: NutrientCode;
  summary: NutrientPeriodSummaryDto;
  target: EffectiveNutrientTargetDto | null;
}) {
  const labelOf = useNutrientSummaryLabel();
  return <>{labelOf(props.code, props.summary, props.target)}</>;
}

function render(
  locale: "de" | "en",
  code: NutrientCode,
  s: NutrientPeriodSummaryDto,
  target: EffectiveNutrientTargetDto | null = null,
) {
  return renderToStaticMarkup(
    <I18nProvider
      initialLocale={locale}
      initialMessages={(locale === "de" ? de : en) as unknown as MessageBundle}
    >
      <Label code={code} summary={s} target={target} />
    </I18nProvider>,
  ).replace(/ /g, " ");
}

describe("the one label under a nutrient's mean", () => {
  it("names the share of the reference or of the own target", () => {
    expect(
      render(
        "de",
        "vitamin_c",
        summary({ percent: 83, percentOf: "reference" }),
      ),
    ).toBe("83 % der Referenz");
    expect(
      render(
        "de",
        "vitamin_d",
        summary({ percent: 43, percentOf: "personal" }),
      ),
    ).toBe("43 % deines Ziels");
  });

  it("counts the days over a limit from seven logged days on", () => {
    const limit = {
      value: 2000,
      origin: "reference",
      direction: "limit",
    } as const;
    expect(render("de", "sodium", summary({ daysAboveLimit: 1 }), limit)).toBe(
      "über 2.000 mg an 1 Tag",
    );
    expect(render("de", "sodium", summary({ daysAboveLimit: 20 }), limit)).toBe(
      "über 2.000 mg an 20 Tagen",
    );
    // Little data: the mean stands alone with its days.
    expect(
      render(
        "de",
        "sodium",
        summary({ loggedDays: 5, daysAboveLimit: 3 }),
        limit,
      ),
    ).toBe("an 5 Tagen");
  });

  it("gives little data no share, only the days", () => {
    expect(render("en", "vitamin_k", summary({ loggedDays: 1 }))).toBe(
      "on 1 day",
    );
  });

  it("counts alcohol by the days with any", () => {
    expect(render("de", "alcohol", summary({ daysWithIntake: 7 }))).toBe(
      "an 7 Tagen",
    );
  });
});
