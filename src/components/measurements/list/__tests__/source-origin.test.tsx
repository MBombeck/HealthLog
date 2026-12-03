/**
 * A relayed reading's origin ("Apple Health, iPhone") lives in the source
 * chip's tooltip and accessible name, never on a second line of the row, so
 * a row with an origin is as tall as one without.
 */
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canManageDomain: () => true,
    inSharedRecord: false,
  }),
}));

import { I18nProvider } from "@/lib/i18n/context";
import { measurementSourceWithOrigin, type Measurement } from "../list-model";
import { MeasurementCardList } from "../measurement-card-list";
import { MeasurementTable } from "../measurement-table";
import type { MeasurementRowContext } from "../row-actions";

const t = ((key: string) =>
  ({
    "measurements.sourceAppleHealth": "Apple Health",
    "measurements.sourceHealthConnect": "Health Connect",
  })[key] ?? key) as unknown as Parameters<
  typeof measurementSourceWithOrigin
>[1];

const rows: MeasurementRowContext = {
  canManage: true,
  selectedIds: new Set<string>(),
  expandedDayKeys: new Set<string>(),
  toggleExpand: () => {},
  navigateForType: () => {},
  startEdit: () => {},
  onToggleRow: () => {},
  onDelete: () => {},
  display: {
    rowDisplay: (m: Measurement) => ({ value: m.value, unit: m.unit }),
    rowIdentityAttrs: () => ({}),
  } as unknown as MeasurementRowContext["display"],
};

const reading = (
  id: string,
  source: string,
  externalSourceVersion?: string,
): Measurement => ({
  id,
  type: "HEART_RATE",
  value: 62,
  unit: "bpm",
  source,
  measuredAt: "2026-11-10T12:00:00.000Z",
  notes: null,
  externalSourceVersion,
});

const wrap = (node: React.ReactNode) =>
  renderToStaticMarkup(<I18nProvider initialLocale="en">{node}</I18nProvider>);

const table = (measurements: Measurement[]) =>
  wrap(
    <MeasurementTable
      measurements={measurements}
      rows={rows}
      filters={
        {
          sortBy: "measuredAt",
          sortDir: "desc",
          toggleSort: () => {},
        } as unknown as Parameters<typeof MeasurementTable>[0]["filters"]
      }
      list={
        {
          selectAll: "none",
          pageIds: [],
          onToggleSelectAll: () => {},
        } as unknown as Parameters<typeof MeasurementTable>[0]["list"]
      }
    />,
  );

describe("measurementSourceWithOrigin", () => {
  it("names the source and the origin behind it", () => {
    expect(
      measurementSourceWithOrigin(
        reading("a", "APPLE_HEALTH", "iPhone15,2"),
        t,
      ),
    ).toBe("Apple Health, iPhone");
    expect(
      measurementSourceWithOrigin(
        reading(
          "b",
          "HEALTH_CONNECT",
          "com.sec.android.app.shealth|Samsung Galaxy Watch6",
        ),
        t,
      ),
    ).toBe("Health Connect, Samsung Health · Samsung Galaxy Watch6");
  });

  it("is null for a row without an origin", () => {
    expect(measurementSourceWithOrigin(reading("c", "WHOOP"), t)).toBeNull();
    expect(
      measurementSourceWithOrigin(reading("d", "APPLE_HEALTH"), t),
    ).toBeNull();
  });
});

describe("the origin in the list", () => {
  const measurements = [
    reading("m1", "APPLE_HEALTH", "Watch7,1"),
    reading("m2", "WHOOP"),
  ];

  it("puts no second line under the source, on either layout", () => {
    expect(table(measurements)).not.toContain("measurement-origin");
    const cards = wrap(
      <MeasurementCardList measurements={measurements} rows={rows} />,
    );
    expect(cards).not.toContain("measurement-origin");
    expect(cards).not.toContain("Apple Watch");
  });

  it("gives the source chip the origin as its accessible name", () => {
    const html = table(measurements);
    expect(html).toMatch(
      /data-testid="measurement-source-badge"[^>]*>Apple Health<span class="sr-only">, Apple Watch<\/span>/,
    );
    // A row without an origin keeps a plain chip, not a focus stop.
    expect(html).toMatch(
      /data-testid="measurement-source-badge"[^>]*>WHOOP<\/span>/,
    );
    expect(html.split('tabindex="0"').length - 1).toBe(1);
  });
});
