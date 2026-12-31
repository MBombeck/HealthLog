/**
 * A sleep apnea night in the add form: picking one of the four figures asks
 * for all of them, and the request holds what was typed and nothing else.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { toast } from "sonner";

import type { AuthUser } from "@/hooks/use-auth";
import type { Locale } from "@/lib/i18n/config";
import { sheetBodyHasUnsavedInput } from "@/components/ui/responsive-sheet";

import { pinDate } from "../../../../tests/browser/clock";
import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { MeasurementForm } from "../measurement-form";

const NOW = "2026-12-20T06:15:00.000Z";
const SEEN = "2026-12-20T05:40:00.000Z";

let api: FetchStub;
let stored: Array<Record<string, unknown>>;
/** The zone of the record a delegate acts on. */
let recordZone: string;

beforeEach(() => {
  pinDate(NOW);
  stored = [];
  recordZone = "Europe/Berlin";
  api = stubFetch()
    .on("POST", "/api/measurements", {
      status: 201,
      data: [{ id: "m1", syncVersion: 1 }],
    })
    .on("GET", "/api/measurements/blood-pressure/time-of-day", () => ({
      data: { timeZone: recordZone },
    }))
    .on("GET", "/api/auth/me/source-priority", {
      data: {
        metricPriority: { sleepApnea: ["MANUAL", "IMPORT", "EXTERNAL"] },
      },
    })
    .on("GET", /^\/api\/measurements\?/, (request) => {
      const query = new URLSearchParams(request.path.split("?")[1]);
      const from = query.get("from");
      return {
        data: {
          measurements: stored.filter(
            (r) =>
              r.type === query.get("type") &&
              (!from || String(r.measuredAt) >= from) &&
              (!query.get("to") || String(r.measuredAt) <= query.get("to")!),
          ),
        },
      };
    });
});

/** The server's answer: a row above its first version was there before. */
const answerSave = (syncVersion: number) =>
  api.on("POST", "/api/measurements", {
    status: syncVersion > 1 ? 200 : 201,
    data: [{ id: "m1", syncVersion }],
  });

const reading = (type: string, value: number, over = {}) => ({
  id: `${type}-1`,
  type,
  value,
  unit: "",
  source: "MANUAL",
  measuredAt: SEEN,
  timeZone: "Europe/Berlin",
  notes: null,
  ...over,
});

async function mount(
  props: Parameters<typeof MeasurementForm>[0] = {},
  user: Partial<AuthUser> = {},
  locale: Locale = "en",
) {
  const onSuccess = vi.fn();
  const { screen } = await renderWithApp(
    <>
      <MeasurementForm
        defaultType="PAP_USAGE"
        onSuccess={onSuccess}
        onCancel={() => {}}
        {...props}
      />
    </>,
    { user: { timezone: "Europe/Berlin", ...user }, locale },
  );
  const save = screen.getByTestId("measurement-save");
  await expect.element(save).toBeEnabled();
  return {
    screen,
    onSuccess,
    save,
    usage: screen.getByLabelText(/^CPAP(-Nutzung| usage)/),
    ahi: screen.getByLabelText(/^AHI/),
    leak: screen.getByLabelText(/^CPAP(-Leckage| leak)/),
    pressure: screen.getByLabelText(/^CPAP(-Druck| pressure)/),
    date: screen.getByLabelText(/^(Woke on|Aufgewacht am)/),
  };
}

const posted = () => api.calls("POST", "/api/measurements").map((r) => r.body);

/** The toast the last save showed. */
const receipt = () => toast.getHistory().at(-1);

/** The account of somebody acting on another person's record. */
const delegate = (level: "write" | "manage", managed = false) =>
  ({
    accountAccess: {
      own: { accountId: "user-1" },
      active: {
        accountId: "owner",
        displayName: "Record",
        username: "record",
        recordKind: managed ? "managed" : "shared",
        level,
        sections: null,
        canWrite: true,
        writableDomains: ["measurements"],
        manageableDomains: level === "manage" ? ["measurements"] : [],
      },
      accounts: [],
    },
  }) as unknown as Partial<AuthUser>;

describe("a night typed in at once", () => {
  it("opens on today, the day the person woke up, and sends all four together", async () => {
    const form = await mount();
    await expect.element(form.date).toHaveValue("12/20/2026");
    await expect.element(form.usage).toHaveFocus();
    await form.usage.fill("7:12");
    await expect
      .element(form.screen.getByText("Read as 7 h 12 min"))
      .toBeVisible();
    await form.ahi.fill("1.8");
    await form.leak.fill("0");
    await form.pressure.fill("9.8");
    await form.save.click();
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(posted()).toEqual([
      [
        { type: "PAP_USAGE", value: 432, measuredAt: NOW },
        { type: "PAP_AHI", value: 1.8, measuredAt: NOW },
        { type: "PAP_LEAK", value: 0, measuredAt: NOW },
        { type: "PAP_PRESSURE", value: 9.8, measuredAt: NOW },
      ],
    ]);
    expect(receipt()).toMatchObject({
      title: "Sleep apnea therapy saved",
      action: { label: "Undo" },
    });
  });

  it("takes a decimal comma and leaves empty fields out", async () => {
    const form = await mount({}, {}, "de");
    await form.usage.fill("7,2");
    await form.leak.fill("10,7");
    await form.save.click();
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(posted()).toEqual([
      [
        { type: "PAP_USAGE", value: 432, measuredAt: NOW },
        { type: "PAP_LEAK", value: 10.7, measuredAt: NOW },
      ],
    ]);
  });

  it("asks for a value when none was entered", async () => {
    const form = await mount();
    await form.save.click();
    await expect
      .element(form.screen.getByRole("alert"))
      .toHaveTextContent("Enter at least one new value.");
    expect(posted()).toEqual([]);
    expect(form.onSuccess).not.toHaveBeenCalled();
  });

  it("names a value out of range at its field and saves none of them", async () => {
    const form = await mount();
    await form.ahi.fill("2");
    await form.pressure.fill("98");
    await form.save.click();
    await expect
      .element(form.screen.getByRole("alert"))
      .toHaveTextContent("Enter a value between 1 and 60 cmH₂O.");
    await expect.element(form.pressure).toHaveAttribute("aria-invalid", "true");
    await expect
      .element(form.pressure)
      .toHaveAccessibleDescription(/between 1 and 60\scmH₂O/);
    await expect.element(form.ahi).not.toHaveAttribute("aria-invalid");
    expect(posted()).toEqual([]);
    await form.pressure.fill("9.8");
    await expect
      .element(form.screen.getByRole("alert"))
      .not.toBeInTheDocument();
  });

  it("keeps what was typed when the save fails", async () => {
    api.on("POST", "/api/measurements", { status: 500, error: "x" });
    const form = await mount();
    await form.usage.fill("6:30");
    await form.ahi.fill("3");
    await form.save.click();
    await expect.element(form.screen.getByRole("alert")).toBeVisible();
    await expect.element(form.usage).toHaveValue("6:30");
    await expect.element(form.ahi).toHaveValue("3");
    expect(form.onSuccess).not.toHaveBeenCalled();
  });

  it("takes the profile's day, not the browser's or the server's", async () => {
    pinDate("2026-12-19T18:15:00.000Z");
    const form = await mount({}, { timezone: "Pacific/Auckland" });
    await expect.element(form.date).toHaveValue("12/20/2026");
    await form.ahi.fill("2");
    await form.save.click();
    await expect.poll(() => posted().length).toBe(1);
    expect(posted()[0]).toEqual([
      { type: "PAP_AHI", value: 2, measuredAt: "2026-12-19T18:15:00.000Z" },
    ]);
  });

  it("opens on today rather than on a day to come", async () => {
    const form = await mount({ defaultDate: "2026-12-21" });
    await expect.element(form.date).toHaveValue("12/20/2026");
  });

  it("opens on the day it was opened from", async () => {
    const form = await mount({ defaultDate: "2026-12-18" });
    await expect.element(form.date).toHaveValue("12/18/2026");
    await form.ahi.fill("2");
    await form.save.click();
    await expect.poll(() => posted().length).toBe(1);
    expect(posted()[0]).toEqual([
      { type: "PAP_AHI", value: 2, measuredAt: "2026-12-18T06:15:00.000Z" },
    ]);
  });
});

describe("a night that has values", () => {
  it("shows them and sends only the changed one, on the night's own time", async () => {
    stored = [reading("PAP_USAGE", 432), reading("PAP_AHI", 1.8)];
    answerSave(2);
    const form = await mount();
    await expect.element(form.usage).toHaveValue("7:12");
    await expect.element(form.ahi).toHaveValue("1.8");
    await expect.element(form.leak).toHaveValue("");
    await form.ahi.fill("2.1");
    await expect.element(form.screen.getByText("Stored: 1.8 /h")).toBeVisible();
    await form.save.click();
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(posted()).toEqual([
      [{ type: "PAP_AHI", value: 2.1, measuredAt: SEEN }],
    ]);
    // Undo deletes, which is not the value before.
    expect(receipt()).toMatchObject({ title: "Sleep apnea therapy saved" });
    expect(receipt()).not.toHaveProperty("action");
  });

  it("says that a cleared value stays, and does not send it", async () => {
    stored = [reading("PAP_USAGE", 432), reading("PAP_AHI", 1.8)];
    const form = await mount();
    await form.ahi.clear();
    await expect
      .element(form.screen.getByText("Stays stored: 1.8 /h"))
      .toBeVisible();
    await form.save.click();
    await expect
      .element(form.screen.getByRole("alert"))
      .toHaveTextContent("Enter at least one new value.");
    expect(api.requests.filter((r) => r.method !== "GET")).toEqual([]);
  });

  it("names the source of a value nobody typed in, before and after a change", async () => {
    stored = [reading("PAP_LEAK", 12, { source: "IMPORT" })];
    const form = await mount();
    await expect.element(form.leak).toHaveValue("12");
    const source = form.screen.getByText("Import", { exact: true });
    await expect.element(source).toBeVisible();
    await form.leak.fill("14");
    await expect
      .element(form.screen.getByText("Stored: 12 L/min (Import)"))
      .toBeVisible();
  });

  it("offers no Undo when another device saved the night meanwhile", async () => {
    answerSave(2);
    const form = await mount();
    await form.ahi.fill("2.1");
    await form.save.click();
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(receipt()).not.toHaveProperty("action");
  });

  it("shows the source the person's order puts first, as the pages do", async () => {
    stored = [
      reading("PAP_LEAK", 20, { id: "i", source: "IMPORT" }),
      reading("PAP_LEAK", 12, {
        id: "e",
        source: "EXTERNAL",
        measuredAt: "2026-12-20T06:10:00.000Z",
      }),
    ];
    const form = await mount();
    await expect.element(form.leak).toHaveValue("20");
  });

  it("leaves the night beside it alone after a change of time zone", async () => {
    pinDate("2026-12-31T23:00:00.000Z");
    stored = [
      reading("PAP_USAGE", 420, { measuredAt: "2026-12-31T06:00:00.000Z" }),
    ];
    const form = await mount(
      { defaultDate: "2026-12-30" },
      { timezone: "America/New_York" },
    );
    await expect.element(form.usage).toHaveValue("");
    await form.usage.fill("5:00");
    await form.save.click();
    await expect.poll(() => posted().length).toBe(1);
    // Still 30 December in Berlin too, where the stored night was filed.
    expect(posted()[0]).toEqual([
      { type: "PAP_USAGE", value: 300, measuredAt: "2026-12-30T12:00:00.000Z" },
    ]);
  });

  it("names the stored night when nothing of today is clear of it", async () => {
    // Half past midnight in Berlin; the night was filed that morning in Los
    // Angeles, where it is still the same day and less than 12 hours later.
    pinDate("2026-12-20T23:30:00.000Z");
    stored = [
      reading("PAP_USAGE", 420, {
        measuredAt: "2026-12-20T15:00:00.000Z",
        timeZone: "America/Los_Angeles",
      }),
    ];
    const form = await mount();
    await form.usage.fill("5:00");
    await form.save.click();
    await expect
      .element(form.screen.getByRole("alert"))
      .toHaveTextContent("Overlaps the stored night of 12/20/2026.");
    expect(posted()).toEqual([]);
  });

  it("shows another night's values when the date changes and keeps the typed one", async () => {
    stored = [
      reading("PAP_USAGE", 432),
      reading("PAP_USAGE", 300, { measuredAt: "2026-12-19T05:40:00.000Z" }),
      reading("PAP_AHI", 4, { measuredAt: "2026-12-19T05:40:00.000Z" }),
    ];
    const form = await mount();
    await form.ahi.fill("2");
    await form.usage.clear();
    await form.date.fill("12/19/2026");
    await userEvent.keyboard("{Tab}");
    await expect.element(form.usage).toHaveValue("5:00");
    await expect.element(form.ahi).toHaveValue("2");
    await expect.element(form.screen.getByText("Stored: 4 /h")).toBeVisible();
  });

  it("holds the save until the night is known, and offers a retry", async () => {
    api.on("GET", /type=PAP_LEAK&from=/, { status: 500, error: "x" });
    const { screen } = await renderWithApp(
      <MeasurementForm defaultType="PAP_USAGE" onCancel={() => {}} />,
      { user: { timezone: "Europe/Berlin" } },
    );
    await screen.getByLabelText(/^CPAP usage/).fill("7");
    const retry = screen.getByRole("button", { name: /retry|try again/i });
    await expect.element(retry).toBeVisible();
    await expect.element(screen.getByTestId("measurement-save")).toBeDisabled();
    await expect
      .element(screen.getByRole("button", { name: "Cancel" }))
      .toBeEnabled();
    api.on("GET", /type=PAP_LEAK&from=/, { data: { measurements: [] } });
    await retry.click();
    await expect.element(screen.getByTestId("measurement-save")).toBeEnabled();
    await expect.element(screen.getByLabelText(/^CPAP usage/)).toHaveValue("7");
  });

  it("does not count as unsaved input until something is typed", async () => {
    stored = [reading("PAP_USAGE", 432)];
    const form = await mount();
    await expect.element(form.usage).toHaveValue("7:12");
    const body = form.usage.element().closest("form") as HTMLElement;
    expect(sheetBodyHasUnsavedInput(body)).toBe(false);
    await form.usage.fill("7:13");
    expect(sheetBodyHasUnsavedInput(body)).toBe(true);
  });
});

describe("somebody else's record", () => {
  it("lets add-only access fill the gaps and not change a typed value", async () => {
    stored = [
      reading("PAP_USAGE", 432),
      reading("PAP_AHI", 3, { source: "EXTERNAL" }),
    ];
    const form = await mount({}, delegate("write"));
    await expect.element(form.usage).toHaveValue("7:12");
    await expect.element(form.usage).toBeDisabled();
    await expect.element(form.ahi).toBeEnabled();
    await form.leak.fill("9");
    await form.save.click();
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(posted()).toEqual([
      [{ type: "PAP_LEAK", value: 9, measuredAt: SEEN }],
    ]);
  });

  it("names, reads and writes the night in the record's own zone", async () => {
    // 00:12 on 1 January in Berlin, 18:12 on 31 December in New York.
    pinDate("2026-12-31T23:12:00.000Z");
    recordZone = "America/New_York";
    stored = [
      reading("PAP_USAGE", 360, {
        measuredAt: "2026-12-31T23:00:00.000Z",
        timeZone: "America/New_York",
      }),
    ];
    const form = await mount({}, delegate("manage", true));
    await expect.element(form.date).toHaveValue("12/31/2026");
    await expect.element(form.date).toHaveAccessibleDescription(/^New York, /);
    await expect.element(form.usage).toHaveValue("6:00");
    await form.usage.fill("5:00");
    await expect
      .element(form.screen.getByText(/Stored: 6/))
      .toBeInTheDocument();
    await form.save.click();
    await expect.poll(() => posted().length).toBe(1);
    expect(posted()[0]).toEqual([
      { type: "PAP_USAGE", value: 300, measuredAt: "2026-12-31T23:00:00.000Z" },
    ]);
  });

  it("holds the save while the record's zone is unknown", async () => {
    api.on("GET", "/api/measurements/blood-pressure/time-of-day", {
      status: 500,
      error: "x",
    });
    const { screen } = await renderWithApp(
      <MeasurementForm defaultType="PAP_USAGE" />,
      { user: { timezone: "Europe/Berlin", ...delegate("manage") } },
    );
    await expect
      .element(screen.getByRole("button", { name: /retry|try again/i }))
      .toBeVisible();
    await expect.element(screen.getByTestId("measurement-save")).toBeDisabled();
  });

  it("says why when a value it cannot see is in the way", async () => {
    api.on("POST", "/api/measurements", {
      status: 403,
      error: "x",
      meta: { errorCode: "sharing.not_permitted" },
    });
    const form = await mount({}, delegate("write"));
    await form.usage.fill("5:00");
    await form.save.click();
    await expect
      .element(form.screen.getByRole("alert"))
      .toHaveTextContent(
        "You can add to this record. Changing or removing entries is something only Record can do.",
      );
    await expect.element(form.usage).toHaveValue("5:00");
  });

  it("lets a guardian correct a managed profile", async () => {
    stored = [reading("PAP_USAGE", 432)];
    const form = await mount({}, delegate("manage", true));
    await expect.element(form.usage).toBeEnabled();
  });
});

describe("picking a figure", () => {
  it("opens the night on that figure, named as one entry", async () => {
    const { screen } = await mount({ defaultType: "PAP_PRESSURE" });
    await expect.element(screen.getByLabelText(/^CPAP pressure/)).toHaveFocus();
    const type = screen.getByRole("combobox", { name: /^Type/ });
    await expect.element(type).toHaveTextContent("Sleep apnea therapy");
    await type.click();
    for (const name of ["CPAP usage", "AHI (CPAP device)", "CPAP leak"]) {
      await expect
        .element(screen.getByRole("option", { name, exact: true }))
        .toBeInTheDocument();
    }
    await userEvent.keyboard("{Escape}");
  });

  it("runs from the date through the figures by keyboard and saves on Enter", async () => {
    const form = await mount();
    await userEvent.keyboard("7{Tab}2{Tab}10{Tab}9{Enter}");
    await expect.poll(() => form.onSuccess.mock.calls.length).toBe(1);
    expect(
      (posted()[0] as Array<{ type: string; value: number }>).map((r) => [
        r.type,
        r.value,
      ]),
    ).toEqual([
      ["PAP_USAGE", 420],
      ["PAP_AHI", 2],
      ["PAP_LEAK", 10],
      ["PAP_PRESSURE", 9],
    ]);
  });

  it("reads nothing about the night for another type", async () => {
    await renderWithApp(<MeasurementForm defaultType="WEIGHT" />);
    await expect.poll(() => api.requests.length).toBeGreaterThan(0);
    expect(api.requests.filter((r) => /PAP_/.test(r.path))).toEqual([]);
  });
});
