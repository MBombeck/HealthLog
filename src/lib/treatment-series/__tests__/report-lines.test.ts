import { describe, expect, it } from "vitest";

import { seriesSessionsCell } from "../report-lines";

const t = (key: string, params?: Record<string, string | number>) =>
  params ? `${key}${JSON.stringify(params)}` : key;

const row = {
  title: "Physiotherapy",
  kind: "THERAPY",
  status: "EXPIRED",
  done: 3,
  plannedSessions: 6,
  startsOn: "2026-10-01",
  validUntil: "2026-11-30",
  endedOn: null,
  firstSessionAt: "2026-10-02T08:00:00.000Z",
  lastSessionAt: "2026-10-20T08:00:00.000Z",
  prescriberName: null,
  performerName: null,
  conditionLabel: null,
};

describe("seriesSessionsCell", () => {
  it("words a series past its last valid day as completed, the count shows what was left", () => {
    expect(seriesSessionsCell(t, row)).toBe(
      'treatmentSeries.progress{"done":3,"planned":6}, treatmentSeries.status.completed',
    );
  });
});
