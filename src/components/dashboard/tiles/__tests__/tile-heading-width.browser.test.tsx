/**
 * The two heart rate variability statistics cannot be compared, so the tile
 * heading must show which one it is. Measured in Inter, in the narrowest tile
 * a one-row strip of five or six gives.
 *
 * Korean and Chinese are left out: their name is wider than any such tile.
 */
import { HeartPulse } from "lucide-react";
import { afterAll, beforeAll, expect, it } from "vitest";
import { page } from "vitest/browser";

import { TrendCard } from "@/components/charts/trend-card";
import { locales } from "@/lib/i18n/config";
import { useTranslations } from "@/lib/i18n/context";
import { metricName } from "@/lib/measurements/type-label-keys";

import { renderWithApp } from "../../../../../tests/browser/render";
import { tileGridClass } from "../tile-grid";

const inter = new FontFace(
  "Inter",
  `url(${new URL("../../../../app/fonts/inter/inter-latin.woff2", import.meta.url).href})`,
  { weight: "100 900" },
);
beforeAll(async () => {
  document.fonts.add(inter);
  await inter.load();
});
afterAll(() => {
  document.fonts.delete(inter);
});

function Strip({ width, count }: { width: number; count: number }) {
  const { t } = useTranslations();
  return (
    <div className="@container font-sans" style={{ width }}>
      <div className={tileGridClass(count)}>
        {Array.from({ length: count }, (_, i) => (
          <TrendCard
            key={i}
            icon={HeartPulse}
            label={metricName("HRV_RMSSD", t)}
            unit="ms"
            latest={47}
            avg7={50}
            avg30={47}
            slope30={null}
          />
        ))}
      </div>
    </div>
  );
}

// The narrowest one-row strip, the 1280 px page, and the last width before
// the wide inset returns; then the first width with it.
const STRIPS = [
  [5, 888],
  [5, 920],
  [5, 979],
  [5, 981],
  [6, 1068],
  [6, 1175],
  [6, 1177],
] as const;

it.each(locales.filter((l) => l !== "ko" && l !== "zh-CN"))(
  "%s: the statistic stays readable",
  async (locale) => {
    await page.viewport(1440, 900);
    for (const [count, width] of STRIPS) {
      const { screen } = await renderWithApp(
        <Strip width={width} count={count} />,
        { locale },
      );
      const titles = [
        ...screen.container.querySelectorAll<HTMLElement>("*"),
      ].filter((el) => getComputedStyle(el).webkitLineClamp === "1");
      expect(titles).toHaveLength(count);
      for (const title of titles) {
        expect(title.textContent).toContain("RMSSD");
        expect(
          title.scrollHeight - title.clientHeight,
          `${count} tiles in ${width} px`,
        ).toBeLessThanOrEqual(1);
      }
      await screen.unmount();
    }
  },
);
