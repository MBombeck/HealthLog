import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import {
  resolveModuleListLayout,
  type ModuleGroupBy,
} from "@/lib/settings/module-list-layout";
import type { VaccinationDTO } from "@/lib/vaccinations/dto";
import type { SeriesPosition } from "@/lib/vaccinations/series";

import { VaccinationList } from "../vaccination-list";

/**
 * The list answers "what have I had" and "where does each series stand": one
 * group per component antigen, a combined dose rendered once in each of its
 * component groups with that component's own resolved position, and a
 * free-text or dead-slug record folded under its verbatim name. The numbers
 * come from the DTO — this suite never asserts a re-derivation.
 */
function record(
  over: Partial<VaccinationDTO> & { id: string; series: SeriesPosition[] },
): VaccinationDTO {
  return {
    occurredAt: "2020-01-01T00:00:00.000Z",
    antigenSlug: null,
    vaccineName: null,
    doseNumber: null,
    seriesDoses: null,
    lotNumber: null,
    lotExpiresOn: null,
    site: null,
    catalogEntry: null,
    customVaccineId: null,
    customVaccine: null,
    practitioner: null,
    encounter: null,
    reminderId: null,
    note: null,
    createdAt: "2020-01-01T00:00:00.000Z",
    updatedAt: "2020-01-01T00:00:00.000Z",
    ...over,
  };
}

/** The list reads the account's view choice; `groupBy` seeds it. */
function withProviders(children: ReactNode, groupBy?: ModuleGroupBy) {
  const client = new QueryClient();
  if (groupBy) {
    client.setQueryData(
      queryKeys.moduleListLayout(),
      resolveModuleListLayout({ vaccinations: { groupBy } }),
    );
  }
  return (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en">{children}</I18nProvider>
    </QueryClientProvider>
  );
}

function render(records: VaccinationDTO[], groupBy?: ModuleGroupBy): string {
  return renderToStaticMarkup(
    withProviders(<VaccinationList records={records} />, groupBy),
  );
}

describe("VaccinationList grouping", () => {
  it("renders a combination dose in every component group", () => {
    const tdap = record({
      id: "tdap-1",
      antigenSlug: "tdap",
      catalogEntry: { slug: "tdap", atc: "J07AJ52", category: "standard" },
      series: [
        { antigen: "tetanus", position: 3, total: 3, booster: false },
        { antigen: "diphtheria", position: 1, total: 3, booster: false },
        { antigen: "pertussis", position: 1, total: 3, booster: false },
      ],
    });
    const html = render([tdap]);

    for (const antigen of ["tetanus", "diphtheria", "pertussis"]) {
      expect(html).toContain(`data-antigen="${antigen}"`);
    }
    // Three appearances of the one record — one per component group.
    const appearances = html.match(/data-vaccination-id="tdap-1"/g) ?? [];
    expect(appearances).toHaveLength(3);
  });

  it("places a monovalent and a combo in the same antigen group with per-component positions", () => {
    const tetanus = record({
      id: "tet-1",
      antigenSlug: "tetanus",
      catalogEntry: { slug: "tetanus", atc: "J07AM01", category: "standard" },
      occurredAt: "2010-05-05T00:00:00.000Z",
      series: [{ antigen: "tetanus", position: 2, total: 3, booster: false }],
    });
    const tdap = record({
      id: "tdap-2",
      antigenSlug: "tdap",
      catalogEntry: { slug: "tdap", atc: "J07AJ52", category: "standard" },
      series: [
        { antigen: "tetanus", position: 3, total: 3, booster: false },
        { antigen: "pertussis", position: 1, total: 3, booster: false },
      ],
    });
    const html = render([tetanus, tdap]);

    // The tetanus group holds both doses; the pertussis group only the Tdap.
    const tetanusSection = html.slice(html.indexOf('data-antigen="tetanus"'));
    expect(tetanusSection).toContain('data-vaccination-id="tet-1"');
    expect(html).toContain('data-antigen="pertussis"');
    // Dose 3 of 3 renders as resolved text, never recomputed.
    expect(html).toContain("Dose 3 of 3");
  });

  it("renders a booster past the series end as a booster, not a position", () => {
    const html = render([
      record({
        id: "boost-1",
        antigenSlug: "tetanus",
        catalogEntry: { slug: "tetanus", atc: "J07AM01", category: "standard" },
        series: [{ antigen: "tetanus", position: 4, total: 3, booster: true }],
      }),
    ]);
    expect(html).toContain("Booster");
    expect(html).not.toContain("Dose 4 of 3");
  });

  it("folds a free-text and a dead-slug record under their verbatim name", () => {
    const free = record({
      id: "free-1",
      vaccineName: "Some old vaccine",
      series: [],
    });
    const deadSlug = record({
      id: "dead-1",
      antigenSlug: "retired-antigen",
      vaccineName: "Retired brand",
      catalogEntry: null,
      series: [],
    });
    const html = render([free, deadSlug]);

    expect(html).toContain('data-antigen="free"');
    expect(html).toContain("Some old vaccine");
    expect(html).toContain("Retired brand");
    // A free-text row shows no series sentence — nothing is guessed.
    const freeSection = html.slice(
      html.indexOf('data-vaccination-id="free-1"'),
    );
    expect(freeSection.slice(0, 400)).not.toContain(
      'data-slot="vaccination-series"',
    );
  });
});

describe("VaccinationList renewal state (#1005)", () => {
  const tdap = record({
    id: "tdap-1",
    antigenSlug: "tdap",
    catalogEntry: { slug: "tdap", atc: "J07AJ52", category: "standard" },
    series: [
      { antigen: "tetanus", position: 3, total: 3, booster: false },
      { antigen: "pertussis", position: 1, total: 3, booster: false },
    ],
  });

  function renderWith(
    renewals: Parameters<typeof VaccinationList>[0]["renewals"],
  ): string {
    return renderToStaticMarkup(
      withProviders(<VaccinationList records={[tdap]} renewals={renewals} />),
    );
  }

  it("marks an overdue booster on its antigen's heading, and only there", () => {
    const html = renderWith([
      {
        antigen: "tetanus",
        reminderId: "rem-1",
        dueAt: "2026-01-10T09:00:00.000Z",
        daysUntil: -30,
        state: "overdue",
      },
    ]);
    expect(html.match(/data-slot="vaccination-renewal"/g)).toHaveLength(1);
    expect(html).toContain('data-state="overdue"');
    expect(html).toContain("Booster overdue since");
    expect(html).toContain("text-warning");
    // It sits inside the tetanus group, not the pertussis one.
    const tetanusGroup = html.slice(
      html.indexOf('data-antigen="tetanus"'),
      html.indexOf('data-antigen="pertussis"') >
        html.indexOf('data-antigen="tetanus"')
        ? html.indexOf('data-antigen="pertussis"')
        : undefined,
    );
    expect(tetanusGroup).toContain('data-slot="vaccination-renewal"');
  });

  it("tints a booster that is due soon and leaves a distant one as plain meta", () => {
    const soon = renderWith([
      {
        antigen: "tetanus",
        reminderId: "rem-1",
        dueAt: "2026-10-10T09:00:00.000Z",
        daysUntil: 16,
        state: "dueSoon",
      },
    ]);
    expect(soon).toContain("Booster due");
    expect(soon).toContain("text-info");
    const later = renderWith([
      {
        antigen: "tetanus",
        reminderId: "rem-1",
        dueAt: "2034-10-10T09:00:00.000Z",
        daysUntil: 2900,
        state: "current",
      },
    ]);
    expect(later).toContain("Next booster");
    expect(later).not.toContain("text-warning");
    expect(later).not.toContain("text-info");
  });

  it("gives each antigen its own renewal when several are planned", () => {
    const html = renderWith([
      {
        antigen: "pertussis",
        reminderId: "rem-p",
        dueAt: "2034-10-10T09:00:00.000Z",
        daysUntil: 2900,
        state: "current",
      },
      {
        antigen: "tetanus",
        reminderId: "rem-t",
        dueAt: "2026-01-10T09:00:00.000Z",
        daysUntil: -30,
        state: "overdue",
      },
    ]);
    const pertussisAt = html.indexOf('data-antigen="pertussis"');
    const tetanusAt = html.indexOf('data-antigen="tetanus"');
    const [first, second] =
      pertussisAt < tetanusAt
        ? [html.slice(pertussisAt, tetanusAt), html.slice(tetanusAt)]
        : [html.slice(tetanusAt, pertussisAt), html.slice(pertussisAt)];
    const pertussis = pertussisAt < tetanusAt ? first : second;
    const tetanus = pertussisAt < tetanusAt ? second : first;
    expect(pertussis).toContain('data-state="current"');
    expect(pertussis).not.toContain('data-state="overdue"');
    expect(tetanus).toContain('data-state="overdue"');
  });

  it("shows nothing when there is no renewal or the grant withholds it", () => {
    expect(renderWith([])).not.toContain("vaccination-renewal");
    expect(renderWith(null)).not.toContain("vaccination-renewal");
  });
});

describe("VaccinationList batch", () => {
  it("shows the batch expiry beside the lot, and nothing when it is absent", () => {
    const withExpiry = record({
      id: "lot-1",
      vaccineName: "Brand",
      lotNumber: "AB12",
      lotExpiresOn: "2027-03-31",
      series: [],
    });
    const html = render([withExpiry]);
    expect(html).toContain('data-slot="vaccination-lot-expires-on"');
    expect(html).toMatch(/expires [^<]*2027/);
    // The end of the line is never cut on a phone.
    expect(html).toContain('data-row-type="wrapped"');
    expect(html).not.toMatch(/data-slot="list-item-meta" class="[^"]*truncate/);

    const without = render([{ ...withExpiry, lotExpiresOn: null }]);
    expect(without).toContain('data-slot="vaccination-lot"');
    expect(without).not.toContain("vaccination-lot-expires-on");
  });
});

describe("VaccinationList by date (#2062)", () => {
  const tdap = record({
    id: "tdap-1",
    antigenSlug: "tdap",
    occurredAt: "2024-06-01T00:00:00.000Z",
    catalogEntry: { slug: "tdap", atc: "J07AJ52", category: "standard" },
    series: [
      { antigen: "tetanus", position: 3, total: 3, booster: false },
      { antigen: "pertussis", position: 1, total: 3, booster: false },
    ],
  });
  const tetanus = record({
    id: "tet-1",
    antigenSlug: "tetanus",
    occurredAt: "2010-05-05T00:00:00.000Z",
    catalogEntry: { slug: "tetanus", atc: "J07AM01", category: "standard" },
    series: [{ antigen: "tetanus", position: 2, total: 3, booster: false }],
  });
  const free = record({
    id: "free-1",
    vaccineName: "Travel shot",
    occurredAt: "2001-01-01T00:00:00.000Z",
    series: [],
  });

  it("opens grouped by vaccine when nothing is chosen", () => {
    const html = render([tdap, tetanus]);
    expect(html).toContain('data-slot="vaccination-group"');
    expect(html).not.toContain('data-vaccination-view="date"');
  });

  it("lists every dose once, in the server's newest-first order, named by its vaccine", () => {
    const html = render([tdap, tetanus, free], "none");
    expect(html).toContain('data-vaccination-view="date"');
    expect(html).not.toContain('data-slot="vaccination-group"');
    const ids = [...html.matchAll(/data-vaccination-id="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(ids).toEqual(["tdap-1", "tet-1", "free-1"]);
    const names = [
      ...html.matchAll(/data-slot="vaccination-name">([^<]+)</g),
    ].map((match) => match[1]);
    expect(names).toHaveLength(3);
    expect(names[2]).toBe("Travel shot");
    expect(names[0]).not.toBe(names[1]);
  });

  it("keeps a single-antigen dose's place in its series and drops it for a combined dose", () => {
    const html = render([tdap, tetanus], "none");
    const rows = html.split('data-vaccination-id="').slice(1);
    expect(rows[0]).not.toMatch(/of 3/);
    expect(rows[1]).toMatch(/2 of 3/);
  });
});
