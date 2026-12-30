/**
 * Which visit's questions a report or a share link carries.
 *
 * Two visits can fall on one day, and one practice must not read what was
 * written for the other, so both forms name the visit and send its id. The
 * answers come from a stand-in server; the forms, the picker and the cache are
 * the app's own.
 */
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { QUERY_CLIENT_DEFAULT_OPTIONS } from "@/lib/pwa/query-client-options";
import { queryKeys } from "@/lib/query-keys";
import { HealthRecordExportPanel } from "../report-selection/selection-panel";
import { ReportScopePicker } from "../report-selection/report-scope-picker";
import { ShareLinkCreateForm } from "../share-link-create-form";

const DAY = 24 * 60 * 60 * 1000;
const inDays = (days: number) => new Date(Date.now() + days * DAY);

const visit = (id: string, name: string, over: object = {}) => ({
  id,
  occurredAt: inDays(5).toISOString(),
  status: "PLANNED",
  kind: "SPECIALIST",
  practitioner: { id: `p-${id}`, name },
  questions: [{ id: `q-${id}`, text: "Why?", done: false }],
  questionsRevision: "r0",
  // The server sends the report's window with every booked visit.
  preparation: {
    from: inDays(-85).toISOString().slice(0, 10),
    to: inDays(5).toISOString().slice(0, 10),
    basis: "default",
    since: null,
    capped: false,
  },
  ...over,
});

/** The other sections of the record, empty here. */
const SECTIONS = [
  "allergies",
  "familyHistory",
  "illness",
  "immunizations",
  "seizures",
  "surgeries",
  "visits",
];
const presence = (visitQuestions: boolean) => ({
  metrics: {},
  records: {
    ...Object.fromEntries(SECTIONS.map((section) => [section, false])),
    visitQuestions,
  },
});

let net: FetchStub;
beforeEach(() => {
  net = stubFetch();
  net.on("GET", "/api/insights/presence", { data: presence(true) });
  net.on("GET", "/api/encounters", {
    data: {
      upcoming: [
        visit("none", "No questions", { questions: [] }),
        visit("off", "Cancelled", { status: "CANCELLED" }),
        visit("skin", "Dr. Skin"),
        visit("gp", "Dr. Home"),
      ],
      past: [
        visit("old", "Long ago", { occurredAt: inDays(-3).toISOString() }),
      ],
    },
  });
  // The file itself is not the subject; a refusal keeps the browser from
  // saving one.
  net.on("POST", "/api/export/health-record", { status: 429, error: "later" });
  net.on("POST", "/api/share-links", { status: 429, error: "later" });
});
afterEach(() => window.history.replaceState(null, "", "/"));

const chooser = () =>
  page.getByRole("combobox", { name: "Questions for the visit" });
const sent = (path: string) =>
  net.calls("POST", path).at(-1)?.body as {
    encounterId?: string;
    selection?: { leaves: string[] };
  };
const generate = () =>
  userEvent.click(page.getByTestId("health-record-generate"));

describe("the export panel", () => {
  it("opens from a visit with its questions ticked and names that visit", async () => {
    window.history.replaceState(
      null,
      "",
      "?reportFrom=2026-01-01&reportTo=2026-02-01&reportVisit=gp",
    );
    await renderWithApp(<HealthRecordExportPanel />);
    await expect.element(chooser()).toHaveValue("gp");
    // Named, and only the visits that have something to print.
    expect(
      [...(chooser().element() as HTMLSelectElement).options].map(
        (option) => option.value,
      ),
    ).toEqual(["skin", "gp"]);
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.encounterId)
      .toBe("gp");
    expect(sent("/api/export/health-record").selection?.leaves).toEqual([
      "VISIT_QUESTIONS",
    ]);

    await chooser().selectOptions("skin");
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.encounterId)
      .toBe("skin");
  });

  it("ticks the questions of the next visit with the standard report", async () => {
    await renderWithApp(<HealthRecordExportPanel />);
    await userEvent.click(page.getByTestId("report-apply-standard-export"));
    await expect.element(chooser()).toHaveValue("skin");
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.encounterId)
      .toBe("skin");
  });

  it("never puts another visit in the place of the one it was opened for", async () => {
    // The last question was ticked off on the phone since the card was drawn.
    window.history.replaceState(
      null,
      "",
      "?reportFrom=2026-01-01&reportTo=2026-02-01&reportVisit=none",
    );
    await renderWithApp(<HealthRecordExportPanel />);
    await expect.element(chooser()).toHaveValue("");
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.selection?.leaves)
      .toEqual(["VISIT_QUESTIONS"]);
    expect(sent("/api/export/health-record").encounterId).toBeUndefined();
    await chooser().selectOptions("skin");
    await expect.element(chooser()).toHaveValue("skin");
  });

  it("keeps the saved selection beside the linked visit", async () => {
    window.history.replaceState(
      null,
      "",
      "?reportFrom=2026-01-01&reportTo=2026-02-01&reportVisit=gp",
    );
    await renderWithApp(<HealthRecordExportPanel />, {
      user: {
        reportSelection: {
          v: 2,
          leaves: ["PATIENT_IDENTITY"],
          format: "pdf",
          rangeDays: 90,
          includeCharts: true,
        },
      },
    });
    await expect.element(chooser()).toHaveValue("gp");
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.selection?.leaves)
      .toEqual(["PATIENT_IDENTITY", "VISIT_QUESTIONS"]);
  });

  it("names the offered visit, and no visit when it has no question", async () => {
    const offer = page.getByRole("button", { name: "Use this window" });
    const { screen } = await renderWithApp(<HealthRecordExportPanel />);
    await userEvent.click(offer);
    expect(chooser().elements()).toHaveLength(0);
    await screen.unmount();

    net.on("GET", "/api/encounters", {
      data: { upcoming: [visit("gp", "Dr. Home")], past: [] },
    });
    await renderWithApp(<HealthRecordExportPanel />);
    await userEvent.click(offer);
    await expect.element(chooser()).toHaveValue("gp");
    await generate();
    await expect
      .poll(() => sent("/api/export/health-record")?.encounterId)
      .toBe("gp");
  });
});

describe("the share link form", () => {
  /** Through their group, the shortest way they can be ticked. */
  const tickQuestions = async () => {
    await userEvent.click(page.getByTestId("report-group-check-history-share"));
  };

  it("leaves the questions out of the standard report", async () => {
    await renderWithApp(<ShareLinkCreateForm />);
    await page.getByLabelText("Label").fill("Practice");
    await userEvent.click(page.getByTestId("report-apply-standard-share"));
    await userEvent.click(page.getByTestId("share-create-submit"));
    await expect
      .poll(() => sent("/api/share-links")?.selection?.leaves)
      .toContain("PATIENT_IDENTITY");
    expect(sent("/api/share-links").selection?.leaves).not.toContain(
      "VISIT_QUESTIONS",
    );
    expect(sent("/api/share-links").encounterId).toBeUndefined();
    expect(chooser().elements()).toHaveLength(0);
  });

  it("chooses no visit ahead and carries the one the person picks", async () => {
    await renderWithApp(<ShareLinkCreateForm />);
    await page.getByLabelText("Label").fill("Practice");
    await tickQuestions();
    await expect.element(chooser()).toHaveValue("");
    await expect.element(chooser()).toHaveDisplayValue("None");
    await userEvent.click(page.getByTestId("share-create-submit"));
    await expect
      .poll(() => net.calls("POST", "/api/share-links").length)
      .toBe(1);
    expect(sent("/api/share-links").encounterId).toBeUndefined();
    await chooser().selectOptions("gp");
    await userEvent.click(page.getByTestId("share-create-submit"));
    await expect.poll(() => sent("/api/share-links")?.encounterId).toBe("gp");
  });

  it("does not move on to another visit while it is open", async () => {
    const { queryClient } = await renderWithApp(<ShareLinkCreateForm />);
    await page.getByLabelText("Label").fill("Practice");
    await tickQuestions();
    await chooser().selectOptions("skin");
    await expect.element(chooser()).toHaveValue("skin");
    // Its last question is ticked off on the phone, and the list comes anew.
    net.on("GET", "/api/encounters", {
      data: { upcoming: [visit("gp", "Dr. Home")], past: [] },
    });
    await queryClient.invalidateQueries({ queryKey: queryKeys.encounters() });
    await expect.element(chooser()).toHaveValue("");
    await userEvent.click(page.getByTestId("share-create-submit"));
    await expect
      .poll(() => sent("/api/share-links")?.selection?.leaves)
      .toContain("VISIT_QUESTIONS");
    expect(sent("/api/share-links").encounterId).toBeUndefined();
  });
});

describe("the picker", () => {
  it("offers a section that got its first entry since the last look", async () => {
    const queryClient = new QueryClient({
      defaultOptions: QUERY_CLIENT_DEFAULT_OPTIONS,
    });
    queryClient.setQueryData(
      queryKeys.insightsPresenceDetail(),
      presence(false),
    );
    await renderWithApp(
      <ReportScopePicker
        surface="export"
        selected={new Set(["VISIT_QUESTIONS"])}
        onChange={() => {}}
      />,
      { queryClient },
    );
    await expect
      .element(page.getByTestId("report-group-row-history-export"))
      .toBeVisible();
  });
});
