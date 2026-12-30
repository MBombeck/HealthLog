/**
 * The guided blood pressure week in a real browser: the row that starts it,
 * the card while it runs (progress, no average before enough readings count)
 * and once it is over (the server's averages as given, the comparison value
 * beside them), ending it early, and what a reader without that right sees.
 */
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";
import type { BpHomeWeekView } from "@/lib/bp-home-week/rule";
import { BpHomeWeekCard } from "../bp-home-week-card";

const capabilities = vi.hoisted(() => ({ manage: true }));
vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canManageDomain: () => capabilities.manage,
  }),
}));

const PATH = "/api/measurements/blood-pressure/home-week";

const RUNNING: BpHomeWeekView = {
  id: "w1",
  status: "active",
  plannedDays: 7,
  startDay: "2027-01-04",
  endDay: "2027-01-10",
  dayIndexToday: 2,
  timeZone: "Europe/Berlin",
  morningHour: 7,
  eveningHour: 20,
  reminders: true,
  days: Array.from({ length: 7 }, (_, i) => ({
    day: `2027-01-${String(4 + i).padStart(2, "0")}`,
    dayIndex: i + 1,
    morning: { state: "complete" as const, readings: [] },
    evening: { state: "open" as const, readings: [] },
  })),
  progress: { countedReadings: 2, plannedReadings: 24 },
  summary: {
    overall: { count: 2 },
    morning: { count: 2 },
    evening: { count: 0 },
    minReadings: 12,
    minPartReadings: 6,
  },
};
const { dayIndexToday: _day, ...REST } = RUNNING;
const OVER: BpHomeWeekView = {
  ...REST,
  status: "completed",
  progress: { countedReadings: 12, plannedReadings: 24 },
  summary: {
    overall: { count: 12, systolic: 125, diastolic: 80 },
    morning: { count: 6, systolic: 128, diastolic: 82 },
    evening: { count: 6, systolic: 123, diastolic: 78 },
    minReadings: 12,
    minPartReadings: 6,
    reference: {
      systolic: 135,
      diastolic: 85,
      citationId: "esh-2021-hbpm-position",
    },
  },
};

async function mount(week: BpHomeWeekView | null, manage = true) {
  capabilities.manage = manage;
  const net = stubFetch().on("GET", PATH, { data: { week } });
  const { screen } = await renderWithApp(<BpHomeWeekCard />);
  return { screen, net };
}
const slot = (name: string) => document.querySelector(`[data-slot="${name}"]`);

describe("BpHomeWeekCard", () => {
  it("starts a week with the chosen day and hours", async () => {
    const { screen, net } = await mount(null);
    net.on("POST", PATH, { status: 201, data: { week: RUNNING } });
    await userEvent.click(screen.getByRole("button", { name: "Start" }));
    await expect
      .element(screen.getByText(/five minutes first\. In the morning, measure/))
      .toBeVisible();
    await userEvent.selectOptions(screen.getByLabelText("Start"), "tomorrow");
    await userEvent.selectOptions(screen.getByLabelText("Morning"), "6");
    await userEvent.click(
      screen.getByRole("dialog").getByRole("button", { name: "Start" }),
    );
    await expect
      .poll(() => net.requests.find((r) => r.method === "POST")?.body)
      .toEqual({
        startDay: "tomorrow",
        morningHour: 6,
        eveningHour: 20,
        reminders: true,
      });
  });

  it("shows the day, the count and today's windows, and no average yet", async () => {
    const { screen } = await mount(RUNNING);
    await expect.element(screen.getByText("Day 2 of 7")).toBeVisible();
    await expect.element(screen.getByText("Readings: 2 of 24")).toBeVisible();
    await expect
      .element(screen.getByText("Today: morning done, evening open"))
      .toBeVisible();
    // The count says it while the week runs.
    expect(slot("bp-home-week-not-enough")).toBeNull();
    expect(slot("bp-home-week-means")).toBeNull();
    expect(slot("bp-home-week-reference")).toBeNull();
  });

  it("shows a dash for the average still missing beside one that is there", async () => {
    const { screen } = await mount({
      ...RUNNING,
      progress: { countedReadings: 6, plannedReadings: 24 },
      summary: {
        ...RUNNING.summary,
        overall: { count: 6 },
        morning: { count: 6, systolic: 128, diastolic: 82 },
      },
    });
    await expect.element(screen.getByText("128/82")).toBeVisible();
    const cells = [
      ...slot("bp-home-week-means")!.querySelectorAll<HTMLElement>(
        "[data-key]",
      ),
    ].map((cell) => [cell.dataset.key, cell.querySelector("dd")?.textContent]);
    expect(cells).toEqual([
      ["morning", "128/82mmHg"],
      ["evening", "—"],
      ["overall", "—"],
    ]);
    expect(slot("bp-home-week-not-enough")).toBeNull();
  });

  it("shows the averages as served, the comparison value beside them", async () => {
    const { screen } = await mount(OVER);
    await expect.element(screen.getByText("128/82")).toBeVisible();
    await expect.element(screen.getByText("123/78")).toBeVisible();
    await expect.element(screen.getByText("125/80")).toBeVisible();
    await expect
      .element(
        screen.getByText(
          /^135\/85.mmHg at home corresponds to 140\/90.mmHg at the doctor’s office \(ESH 2021\)$/,
        ),
      )
      .toBeVisible();
    expect(slot("bp-home-week-not-enough")).toBeNull();
    expect(slot("bp-home-week-today")).toBeNull();
  });

  it("says why a week that is over has no average", async () => {
    const { screen } = await mount({
      ...OVER,
      progress: RUNNING.progress,
      summary: RUNNING.summary,
    });
    await expect
      .element(screen.getByText("Not enough readings for an average"))
      .toBeVisible();
  });

  it("ends the week only after the question", async () => {
    const { screen, net } = await mount(RUNNING);
    net.on("POST", `${PATH}/w1/cancel`, { data: { week: RUNNING } });
    await userEvent.click(screen.getByRole("button", { name: "More options" }));
    await userEvent.click(screen.getByRole("menuitem", { name: "End week" }));
    expect(net.requests.some((r) => r.method === "POST")).toBe(false);
    await userEvent.click(
      screen.getByRole("alertdialog").getByRole("button", { name: "End week" }),
    );
    await expect
      .poll(() => net.requests.some((r) => r.path === `${PATH}/w1/cancel`))
      .toBe(true);
  });

  it("offers a reader without the right neither a start nor an end", async () => {
    const { screen } = await mount(RUNNING, false);
    await expect.element(screen.getByText("Readings: 2 of 24")).toBeVisible();
    expect(slot("bp-home-week-more")).toBeNull();
  });
});
