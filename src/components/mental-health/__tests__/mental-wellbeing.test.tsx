import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import en from "../../../../messages/en.json";
import nl from "../../../../messages/nl.json";
import { seedQuestionnaireWording } from "@/__tests__/helpers/questionnaire-wording";

/**
 * Mental-wellbeing surface redesign (v1.25.3). The check-in wizard itself is
 * driven in a real browser by `check-in-wizard.browser.test.tsx` (steps,
 * keys, review, follow-up, the unvalidated-translation note, the posted
 * body); its step arithmetic is pinned in `check-in-nav.test.ts`. These tests
 * pin the rendered contracts of the rest of the surface: the disclaimer renders ONLY on the landing (never while testing),
 * a positive item-9 surfaces the crisis card, and (v1.27.9) the landing is
 * intro + instrument cards only — the dated history + trend chart live in the
 * per-instrument detail a card click opens, pinned to one instrument.
 */

vi.mock("@/lib/api/api-fetch", () => ({
  apiGet: () => new Promise(() => {}),
  apiPost: () => new Promise(() => {}),
}));

import { MentalWellbeing } from "../mental-wellbeing";
import { CheckInWizard } from "../check-in-wizard";
import { AssessmentResult } from "../assessment-result";
import { AssessmentHistory } from "../assessment-history";
import { InstrumentCard } from "../instrument-card";
import { InstrumentDetail } from "../instrument-detail";
import type { AssessmentRow, CreateResponse } from "../types";

const mh = en.mentalHealth;

function withProviders(node: React.ReactNode): string {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The landing now distinguishes loading from an empty record: while the
  // history read is in flight it paints skeletons rather than the instrument
  // cards' "not taken yet" copy, since that copy is a claim about the user's
  // record. These tests exercise the LOADED landing, so seed the read as a
  // settled empty result. The failed and in-flight states are covered in
  // `failed-read-never-empty.test.tsx`.
  queryClient.setQueryData(queryKeys.mentalHealthAssessments(), {
    data: { assessments: [] },
    cap: null,
  });
  seedQuestionnaireWording(queryClient);
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <I18nProvider initialLocale="en">{node}</I18nProvider>
    </QueryClientProvider>,
  );
}

describe("landing chrome (v1.25.5 — disclaimer + heading removed)", () => {
  it("does NOT render the voluntary-self-test disclaimer anywhere", () => {
    // The disclaimer line + its (i) tooltip were removed from the landing;
    // the page leads with the description and the instrument cards.
    const html = withProviders(<MentalWellbeing />);
    expect(html).not.toContain('data-slot="mental-health-disclaimer"');
    expect(html).not.toContain("voluntary self-tests, not a diagnosis");
  });

  it("keeps the page title for screen readers but not as a visible heading", () => {
    const html = withProviders(<MentalWellbeing />);
    // The title survives as an sr-only h1 for the document outline.
    expect(html).toContain(mh.pageTitle);
    expect(html).toContain("sr-only");
    // …and the privacy note sits behind the title's (i).
    expect(html).toContain('data-hint="page-header-info"');
  });
});

describe("item-9 crisis surfacing on the result", () => {
  function result(crisis: CreateResponse["crisis"]): CreateResponse {
    return {
      assessment: {
        id: "a1",
        instrument: "PHQ9",
        locale: "en",
        wording: "validated",
        totalScore: 18,
        severityBand: "modSevere",
        item9Flagged: crisis !== null,
        crisisShownAt: crisis !== null ? "2026-06-20T00:00:00.000Z" : null,
        takenAt: "2026-06-20T00:00:00.000Z",
      },
      actionThreshold: 10,
      crisis,
    };
  }

  it("renders the crisis card when item 9 is flagged", () => {
    const html = withProviders(
      <AssessmentResult
        result={result({
          emergencyNumber: "112",
          resources: [{ id: "findahelpline", contacts: ["findahelpline.com"] }],
        })}
        onTakeAnother={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).toContain('data-slot="mental-health-crisis-card"');
    // crisis.title carries an apostrophe (escaped by SSR) — assert a slice.
    expect(html).toContain("have to face this alone");
  });

  it("omits the crisis card when item 9 is not flagged", () => {
    const html = withProviders(
      <AssessmentResult
        result={result(null)}
        onTakeAnother={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).not.toContain('data-slot="mental-health-crisis-card"');
    // The result still paints.
    expect(html).toContain(mh.result.title);
  });
});

describe("history rendering", () => {
  const rows: AssessmentRow[] = [
    {
      id: "h1",
      instrument: "PHQ9",
      locale: "en",
      wording: "validated",
      totalScore: 16,
      severityBand: "modSevere",
      item9Flagged: true,
      crisisShownAt: "2026-06-20T00:00:00.000Z",
      takenAt: "2026-06-20T00:00:00.000Z",
    },
    {
      id: "h2",
      instrument: "PHQ9",
      locale: "en",
      wording: "validated",
      totalScore: 4,
      severityBand: "minimal",
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-05-20T00:00:00.000Z",
    },
  ];

  const html = withProviders(
    <AssessmentHistory rows={rows} instrument="PHQ9" />,
  );

  it("paints the pinned dated list with the trend-chart shell, no instrument toggle", () => {
    // v1.27.9 — the history is pinned to one instrument inside the detail
    // surface: no PHQ-9/GAD-7 tablist, and the lazy chart's skeleton shell
    // holds the layout in SSR (recharts itself stays off first-load JS).
    expect(html).toContain('data-slot="history-list"');
    expect(html).toContain('data-pinned="PHQ9"');
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain(mh.band.PHQ9.modSevere);
  });

  it("marks a flagged row with the discreet support marker", () => {
    expect(html).toContain('data-slot="history-flagged-marker"');
    expect(html).toContain(mh.history.flaggedBadge);
  });

  it("renders the empty state with no rows for the pinned instrument", () => {
    const empty = withProviders(
      <AssessmentHistory rows={rows} instrument="SCI" />,
    );
    expect(empty).toContain(mh.history.empty);
    expect(empty).not.toContain('data-slot="history-list"');
  });

  it("stays OFF the landing entirely (intro + cards only)", () => {
    const landing = withProviders(<MentalWellbeing />);
    expect(landing).not.toContain('data-slot="mental-health-history"');
    expect(landing).not.toContain('data-slot="history-list"');
  });
});

describe("WHO-5 / SCI on the same infrastructure (v1.27.9)", () => {
  it("renders all four instrument cards on the landing", () => {
    const html = withProviders(<MentalWellbeing />);
    for (const code of ["PHQ-9", "GAD-7", "WHO-5", "SCI"]) {
      expect(html).toContain(code);
    }
    // No topic chip repeating the card's title.
    expect(html).not.toContain(">Worry<");
    // The landing stays lean: no rhythm-hint paragraph between the header
    // and the cards (removed on maintainer review of v1.27.10).
    expect(html).not.toContain("Rhythmus");
  });

  it("shows the gentle PHQ-9 pointer on a WHO-5 total of 50 or below", () => {
    const result: CreateResponse = {
      assessment: {
        id: "w1",
        instrument: "WHO5",
        locale: "en",
        wording: "validated",
        totalScore: 48,
        severityBand: "low",
        item9Flagged: false,
        crisisShownAt: null,
        takenAt: "2026-06-20T00:00:00.000Z",
      },
      actionThreshold: 50,
      crisis: null,
    };
    const html = withProviders(
      <AssessmentResult
        result={result}
        onTakeAnother={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).toContain('data-slot="result-follow-up-hint"');
    expect(html).toContain(mh.followUpHint.who5);
    // Required WHO attribution rides the result view.
    expect(html).toContain("CC BY-NC-SA 3.0 IGO");
    expect(html).not.toContain('data-slot="mental-health-crisis-card"');
  });

  it("suppresses the hint on a good WHO-5 total (direction is inverted vs PHQ-9)", () => {
    const result: CreateResponse = {
      assessment: {
        id: "w2",
        instrument: "WHO5",
        locale: "en",
        wording: "validated",
        totalScore: 80,
        severityBand: "good",
        item9Flagged: false,
        crisisShownAt: null,
        takenAt: "2026-06-20T00:00:00.000Z",
      },
      actionThreshold: 50,
      crisis: null,
    };
    const html = withProviders(
      <AssessmentResult
        result={result}
        onTakeAnother={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).not.toContain('data-slot="result-follow-up-hint"');
  });

  it("shows the neutral SCI band wording at 16 or below, with the Sleepio/BMJ attribution", () => {
    const result: CreateResponse = {
      assessment: {
        id: "s1",
        instrument: "SCI",
        locale: "en",
        wording: "validated",
        totalScore: 14,
        severityBand: "belowThreshold",
        item9Flagged: false,
        crisisShownAt: null,
        takenAt: "2026-06-20T00:00:00.000Z",
      },
      actionThreshold: 16,
      crisis: null,
    };
    const html = withProviders(
      <AssessmentResult
        result={result}
        onTakeAnother={() => {}}
        onBack={() => {}}
      />,
    );
    expect(html).toContain(mh.followUpHint.sci);
    expect(html).toContain(mh.band.SCI.belowThreshold);
    expect(html).toContain("BMJ Open");
  });

  it("pinned history renders the WHO-5 / SCI series through the same component", () => {
    const row: AssessmentRow = {
      id: "t1",
      instrument: "WHO5",
      locale: "en",
      wording: "validated",
      totalScore: 72,
      severityBand: "good",
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-06-20T00:00:00.000Z",
    };
    const html = withProviders(
      <AssessmentHistory rows={[row]} instrument="WHO5" />,
    );
    expect(html).toContain('data-pinned="WHO5"');
    expect(html).toContain(mh.band.WHO5.good);
  });
});

describe("instrument card (no result before the check-in)", () => {
  const lastRow: AssessmentRow = {
    id: "l1",
    instrument: "PHQ9",
    locale: "en",
    wording: "validated",
    totalScore: 17,
    severityBand: "modSevere",
    item9Flagged: false,
    crisisShownAt: null,
    takenAt: "2026-06-20T00:00:00.000Z",
  };

  function card(
    instrument: AssessmentRow["instrument"],
    last?: AssessmentRow,
    canStart = true,
  ): string {
    return withProviders(
      <InstrumentCard
        instrument={instrument}
        last={last}
        reminder={undefined}
        now={Date.parse("2026-06-22T10:00:00.000Z")}
        canStart={canStart}
        onStart={() => {}}
        onOpenHistory={() => {}}
      />,
    );
  }

  it("names the questionnaire, without a topic chip, and says it was not filled in yet", () => {
    const html = card("PHQ9");
    expect(html).toContain('data-slot="instrument-card"');
    expect(html).toContain("PHQ-9");
    expect(html).not.toContain(">Mood<");
    expect(html).toContain(mh.card.neverTaken);
    expect(html).toContain('data-slot="instrument-card-start"');
    // Nothing to look back on: History is there but cannot open.
    expect(html).toMatch(/data-slot="instrument-card-history"[^>]*disabled/);
  });

  it("says when it was last filled in, never the score or its range", () => {
    const html = card("PHQ9", lastRow);
    expect(html).toContain('data-slot="instrument-card-last"');
    expect(html).not.toContain(mh.card.neverTaken);
    expect(html).not.toContain(mh.band.PHQ9.modSevere);
    expect(html).not.toContain(">17<");
    expect(html).not.toContain(mh.lastScore);
  });

  it("offers no start inside somebody else's record", () => {
    const html = card("GAD7", undefined, false);
    expect(html).not.toContain('data-slot="instrument-card-start"');
    expect(html).toContain('data-slot="instrument-card-history"');
  });
});

describe("landing shows no result before a check-in", () => {
  it("renders four cards and none of the stored scores or ranges", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const rows: AssessmentRow[] = (
      [
        ["PHQ9", 21, "severe"],
        ["GAD7", 12, "moderate"],
        ["WHO5", 36, "low"],
        ["SCI", 9, "belowThreshold"],
      ] as const
    ).map(([instrument, totalScore, severityBand], i) => ({
      id: `r${i}`,
      instrument,
      locale: "en",
      wording: "validated",
      totalScore,
      severityBand,
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-06-20T00:00:00.000Z",
    }));
    queryClient.setQueryData(queryKeys.mentalHealthAssessments(), {
      data: { assessments: rows },
      cap: null,
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <I18nProvider initialLocale="en">
          <MentalWellbeing />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(html.match(/data-slot="instrument-card"/g)).toHaveLength(4);
    for (const band of [
      mh.band.PHQ9.severe,
      mh.band.GAD7.moderate,
      mh.band.WHO5.low,
      mh.band.SCI.belowThreshold,
    ]) {
      expect(html).not.toContain(band);
    }
    for (const score of [21, 12, 36, 9]) {
      expect(html).not.toContain(`>${score}<`);
    }
    expect(html).not.toContain('data-slot="instrument-detail"');
  });
});

describe("instrument history (opened from a card's History action)", () => {
  const rows: AssessmentRow[] = [
    {
      id: "d1",
      instrument: "SCI",
      locale: "en",
      wording: "validated",
      totalScore: 22,
      severityBand: "aboveThreshold",
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-06-20T00:00:00.000Z",
    },
    {
      id: "d2",
      instrument: "PHQ9",
      locale: "en",
      wording: "validated",
      totalScore: 4,
      severityBand: "minimal",
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-06-01T00:00:00.000Z",
    },
  ];

  it("shows last score + band, the pinned history and the attribution", () => {
    const html = withProviders(
      <InstrumentDetail instrument="SCI" rows={rows} />,
    );
    expect(html).toContain('data-slot="instrument-detail"');
    expect(html).toContain('data-slot="instrument-detail-last-score"');
    expect(html).toContain(mh.band.SCI.aboveThreshold);
    // The pinned history (chart shell + dated list) rides inside the detail.
    expect(html).toContain('data-pinned="SCI"');
    expect(html).toContain('data-slot="history-list"');
    // …filtered to the pinned instrument: the PHQ-9 row stays out.
    expect(html).not.toContain(mh.band.PHQ9.minimal);
    // Required attribution line.
    expect(html).toContain("Sleepio Limited");
  });
});

describe("questionnaires in the reader's language", () => {
  function renderIn(locale: "nl" | "de", node: React.ReactNode): string {
    const queryClient = new QueryClient();
    seedQuestionnaireWording(queryClient);
    return renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <I18nProvider
          initialLocale={locale}
          initialMessages={locale === "nl" ? nl : undefined}
        >
          {node}
        </I18nProvider>
      </QueryClientProvider>,
    );
  }

  // Kept here rather than in the browser suite: the frame before the
  // language's chunk arrives is the one a server render always paints, and a
  // browser loads the chunk before a test can look.
  it("holds the step's place while the language's text loads", () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale="nl" initialMessages={nl}>
          <CheckInWizard
            instrument="SCI"
            onSubmit={() => {}}
            onBack={() => {}}
            isPending={false}
            isError={false}
          />
        </I18nProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain('data-slot="check-in-loading"');
    expect(html).not.toContain('data-slot="check-in-question"');
    expect(html).not.toContain('data-slot="check-in-unvalidated-note"');
  });

  it("the result and the history mark an unvalidated translation, and only that", () => {
    const row = (wording: AssessmentRow["wording"]): AssessmentRow => ({
      id: `s-${wording}`,
      instrument: "SCI",
      locale: "nl",
      wording,
      totalScore: 20,
      severityBand: "aboveThreshold",
      item9Flagged: false,
      crisisShownAt: null,
      takenAt: "2026-06-20T00:00:00.000Z",
    });
    const result = (wording: AssessmentRow["wording"]) =>
      renderIn(
        "nl",
        <AssessmentResult
          result={{
            assessment: row(wording),
            actionThreshold: 16,
            crisis: null,
          }}
          onTakeAnother={() => {}}
          onBack={() => {}}
        />,
      );
    expect(result("unvalidated_translation")).toContain(
      nl.mentalHealth.wording.resultUnvalidated,
    );
    for (const other of ["validated", "original_en", null] as const) {
      expect(result(other)).not.toContain('data-slot="result-wording-note"');
    }
    const history = renderIn(
      "nl",
      <AssessmentHistory
        instrument="SCI"
        rows={[row("unvalidated_translation"), row("original_en")]}
      />,
    );
    expect(history.split('data-slot="history-wording-note"').length - 1).toBe(
      1,
    );
    expect(history).toContain(nl.mentalHealth.wording.historyUnvalidated);
  });
});
