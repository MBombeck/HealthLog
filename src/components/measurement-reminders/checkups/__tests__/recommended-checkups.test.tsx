import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  moveRecommendation,
  useCheckupRecommendations,
} from "@/hooks/use-checkup-recommendations";
import type {
  CheckupRecommendation,
  CheckupRecommendations,
} from "@/lib/checkups/recommendations";
import { I18nProvider } from "@/lib/i18n/context";

import { RecommendedCheckups } from "../recommended-checkups";

const caps = vi.hoisted(() => ({ canManage: true, inSharedRecord: false }));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canManageDomain: () => caps.canManage,
    inSharedRecord: caps.inSharedRecord,
  }),
}));
vi.mock("@/hooks/use-checkup-recommendations", async (original) => ({
  ...(await original<typeof import("@/hooks/use-checkup-recommendations")>()),
  useCheckupRecommendations: vi.fn(),
  useRecommendationChoices: () => ({
    setCountry: vi.fn(),
    setHidden: vi.fn(),
  }),
}));

const item = (id: CheckupRecommendation["id"]): CheckupRecommendation => ({
  id,
  cadence: {
    kind: "interval",
    options: [{ method: null, everyMonths: 24, upToMonths: null }],
  },
  minAge: 35,
  maxAge: null,
  condition: null,
  intervalDays: 730,
  source: { label: "G-BA", url: "https://www.g-ba.de/" },
});

function render(over: Partial<CheckupRecommendations>) {
  vi.mocked(useCheckupRecommendations).mockReturnValue({
    data: { country: "DE", missing: [], items: [], hidden: [], ...over },
  } as ReturnType<typeof useCheckupRecommendations>);
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <RecommendedCheckups enabled onAdd={vi.fn()} />
    </I18nProvider>,
  );
}

beforeEach(() => {
  caps.canManage = true;
  caps.inSharedRecord = false;
});

describe("RecommendedCheckups", () => {
  it("draws a row with the rhythm, the ages, the source and two controls", () => {
    const html = render({ items: [item("skin_cancer")] });
    expect(html).toContain('data-recommendation="skin_cancer"');
    expect(html).toContain("Every 2 years, from age 35");
    expect(html).toContain('href="https://www.g-ba.de/"');
    expect(html).toContain('data-slot="recommendation-add"');
    expect(html).toContain('data-slot="recommendation-menu"');
  });

  it("is not there without a row, put-away ones included", () => {
    expect(render({})).toBe("");
    expect(render({ hidden: [item("skin_cancer")] })).toBe("");
  });

  it("leads to the profile while a field is missing, for the owner only", () => {
    const html = render({ missing: ["birthDate"] });
    expect(html).toContain('href="/settings/account#profile"');
    expect(html).not.toContain("data-recommendation");
    caps.inSharedRecord = true;
    expect(render({ missing: ["birthDate"] })).toBe("");
  });

  it("offers a delegate only what the grant holds", () => {
    caps.inSharedRecord = true;
    const managing = render({ items: [item("skin_cancer")] });
    expect(managing).toContain('data-slot="recommendation-add"');
    expect(managing).not.toContain('data-slot="recommendation-menu"');
    caps.canManage = false;
    const reading = render({ items: [item("skin_cancer")] });
    expect(reading).toContain('data-recommendation="skin_cancer"');
    expect(reading).not.toContain('data-slot="recommendation-add"');
  });
});

describe("moveRecommendation", () => {
  it("moves one between the listed and the put-away ones", () => {
    const data: CheckupRecommendations = {
      country: "DE",
      missing: [],
      items: [item("skin_cancer"), item("dental")],
      hidden: [],
    };
    const away = moveRecommendation(data, "dental", true);
    expect(away.items.map((i) => i.id)).toEqual(["skin_cancer"]);
    expect(away.hidden.map((i) => i.id)).toEqual(["dental"]);
    expect(moveRecommendation(away, "dental", false)).toEqual(data);
  });
});
