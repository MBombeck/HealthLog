/**
 * v1.39.4 (#1040) — the detail header's "Ended" status follows the
 * server's `courseStatus`. It used to compare the end date's UTC midnight
 * with the clock, which read the whole last course day as ended.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { I18nProvider } from "@/lib/i18n/context";
import { MedicationDetailSummary } from "@/components/medications/medication-detail-summary";

const payload = {
  id: "m1",
  name: "Amoxicillin",
  dose: "500 mg",
  category: "ANTIBIOTIC",
  notificationsEnabled: true,
  startsOn: new Date("2026-09-20T00:00:00Z"),
  endsOn: new Date("2026-09-27T00:00:00Z"),
  oneShot: false,
  schedules: [
    {
      windowStart: "08:00",
      windowEnd: "09:00",
      timesOfDay: ["08:00"],
      rrule: "FREQ=DAILY",
    },
  ],
};

function render(
  courseStatus: "UPCOMING" | "CURRENT" | "ENDED",
  schedules = payload.schedules,
) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <QueryClientProvider client={new QueryClient()}>
        <MedicationDetailSummary
          name="Amoxicillin"
          dose="500 mg"
          active
          courseStatus={courseStatus}
          payload={{ ...payload, schedules }}
          oneShot={false}
          startsOn="2026-09-20T00:00:00.000Z"
        />
      </QueryClientProvider>
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  // The last course day, mid-morning in UTC.
  vi.setSystemTime(new Date("2026-09-27T10:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("<MedicationDetailSummary> — course status (#1040)", () => {
  it("reads as active on the last course day", () => {
    const html = render("CURRENT");
    expect(html).toContain("bg-success");
    expect(html).not.toContain("bg-muted-foreground");
  });

  it("reads as ended once the server says the course is over", () => {
    const html = render("ENDED");
    expect(html).toContain("bg-muted-foreground");
    expect(html).not.toContain("bg-success");
  });
});

describe("<MedicationDetailSummary> — one line", () => {
  it("names the dose and the cadence without the course window", () => {
    const html = render("CURRENT");
    expect(html).toContain('data-slot="medication-detail-cadence-line"');
    expect(html).toContain("500 mg");
    // The start and end dates moved into the overview's plan card.
    expect(html).not.toContain("Start");
    expect(html).not.toContain("medication-detail-note");
  });
});

describe("<MedicationDetailSummary> — several schedule rows", () => {
  const row = (time: string, rrule = "FREQ=DAILY") => ({
    windowStart: time,
    windowEnd: time,
    timesOfDay: [time],
    rrule,
  });
  const line = (...rows: ReturnType<typeof row>[]) =>
    render("CURRENT", rows).match(
      /data-slot="medication-detail-cadence-line".*?<span class="text-muted-foreground">([^<]+)</,
    )![1];

  it("names the times of every row of one cadence, in order", () => {
    const both = line(row("20:00"), row("08:00"));
    expect(both).toMatch(/08:00 AM and 08:00 PM$/);
    expect(both).toBe(
      line({ ...row("08:00"), timesOfDay: ["08:00", "20:00"] }),
    );
  });

  it("names a second cadence instead of dropping it", () => {
    const both = line(row("08:00"), row("20:00", "FREQ=WEEKLY;BYDAY=MO"));
    expect(both).toBe(
      `${line(row("08:00"))}; ${line(row("20:00", "FREQ=WEEKLY;BYDAY=MO"))}`,
    );
  });
});

// #1865 — a medication without schedule rows read "Daily, at 08:00", the
// wizard's default, while the cards below said there was no plan.
describe("<MedicationDetailSummary> — no schedule", () => {
  it("says no schedule is set up instead of a default cadence", () => {
    const html = renderToStaticMarkup(
      <I18nProvider initialLocale="en">
        <QueryClientProvider client={new QueryClient()}>
          <MedicationDetailSummary
            name="Vitamin D"
            dose="1000 IU"
            active
            payload={{ ...payload, schedules: [] }}
            oneShot={false}
          />
        </QueryClientProvider>
      </I18nProvider>,
    );
    expect(html).toContain("No schedule set up.");
    expect(html).not.toContain("08:00");
  });
});
