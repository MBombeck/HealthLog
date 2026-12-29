/**
 * The take button records the slot the card shows and reads "Take" whether
 * the dose is due or still ahead: an early take is not called out on the
 * card, its toast names the dose it counted for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/hooks/use-record-capabilities", () => ({
  useRecordCapabilities: () => ({
    canWriteDomain: () => true,
    canManageDomain: () => true,
  }),
  useActiveRecordName: () => null,
}));

import { I18nProvider } from "@/lib/i18n/context";
import { MedicationIntakeActions } from "@/components/medications/card-parts/medication-intake-actions";
import { opensIntakeForm } from "@/components/medications/use-card-intake";
import { cardTakeSlot } from "@/lib/medications/dose-state/pill";

const SLOT = "2026-11-21T08:00:00.000Z";
const dose = (state: string) => ({
  state,
  targetAt: SLOT,
  dueAt: "2026-11-21T07:00:00.000Z",
  overdueSince: "2026-11-21T09:00:00.000Z",
  missedAfter: "2026-11-21T12:00:00.000Z",
});

function render(slot: ReturnType<typeof cardTakeSlot>) {
  return renderToStaticMarkup(
    <I18nProvider initialLocale="en">
      <MedicationIntakeActions
        intakeLoading={null}
        onRecordIntake={() => {}}
        slot={slot}
      />
    </I18nProvider>,
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.stubEnv("TZ", "UTC");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("the take button's slot", () => {
  // The button keeps its one word on every slot, as on the detail page; the
  // slot's time stands on the card's next-dose line.
  it("keeps the one word and says nothing more while the dose is due", () => {
    const now = new Date("2026-11-21T08:10:00.000Z");
    vi.setSystemTime(now);
    const html = render(cardTakeSlot(dose("due"), { nextDueAt: SLOT }, now));
    expect(html).toMatch(/>Take<\/button>/);
    expect(html).not.toMatch(/Take \(/);
    expect(html).not.toContain("data-early");
  });

  it("reads the same before the dose window opens, bound to the slot", () => {
    const now = new Date("2026-11-21T06:30:00.000Z");
    vi.setSystemTime(now);
    const slot = cardTakeSlot(dose("upcoming"), { nextDueAt: SLOT }, now);
    expect(slot).toEqual({ at: new Date(SLOT), binding: "pinned" });
    const html = render(slot);
    expect(html).toMatch(/>Take<\/button>/);
    expect(html).not.toMatch(/early/i);
  });

  it("keeps the one word for a slot that is not today", () => {
    const now = new Date("2026-11-20T20:00:00.000Z");
    vi.setSystemTime(now);
    const html = render({
      at: new Date(SLOT),
      binding: "pinned",
    });
    expect(html).toMatch(/>Take<\/button>/);
  });

  it("keeps the plain label without a slot", () => {
    expect(render(null)).toMatch(/>Take<\/button>|Take<\/button>/);
  });
});

/**
 * The slot on the button is the slot the take counts for, across a day.
 * At noon "Take (07:00 PM)" posted the evening slot as `scheduledFor`; the
 * server does not bind a named slot ahead of the take, filed an extra dose,
 * and the card said "taken" while the 19:00 dose stayed open. Every take
 * now carries a binding the server honours, and the one that would not
 * count says so on the button.
 */
describe("the take button counts for the slot it names", () => {
  const EVENING = "2026-11-21T19:00:00.000Z";
  const evening = (state: string) => ({
    state,
    targetAt: EVENING,
    dueAt: "2026-11-21T18:00:00.000Z",
    overdueSince: "2026-11-21T20:00:00.000Z",
    missedAfter: "2026-11-21T23:00:00.000Z",
  });
  const at = (hhmm: string) => new Date(`2026-11-21T${hhmm}:00.000Z`);

  it.each([
    // [clock, binding]: an extra dose more than six hours ahead (the reach of
    // the server's nearest-slot rule), pinned to the slot within them, the
    // named slot once the dose is open.
    ["11:59", "extra"],
    ["12:59", "extra"],
    ["13:00", "pinned"],
    ["15:00", "pinned"],
    ["17:30", "pinned"],
    ["18:10", "slot"],
    ["21:00", "slot"],
    ["23:30", "slot"],
  ])("at %s the take binds as %s", (clock, binding) => {
    const now = at(clock);
    const slot = cardTakeSlot(evening("upcoming"), { nextDueAt: EVENING }, now);
    expect(slot?.at.toISOString()).toBe(EVENING);
    expect(slot?.binding).toBe(binding);
  });

  it("sends the field the server binds by, for each binding", async () => {
    const { cardIntakeBody } =
      await import("@/components/medications/use-medication-intake");
    const slotAt = new Date(EVENING);
    expect(cardIntakeBody(false, { at: slotAt, binding: "slot" })).toEqual({
      skipped: false,
      scheduledFor: EVENING,
    });
    expect(cardIntakeBody(false, { at: slotAt, binding: "pinned" })).toEqual({
      skipped: false,
      forceSlotInstant: EVENING,
    });
    expect(cardIntakeBody(false, { at: slotAt, binding: "extra" })).toEqual({
      skipped: false,
      extraDose: true,
    });
    // A skip names the slot it skips, whatever a take would do.
    expect(cardIntakeBody(true, { at: slotAt, binding: "extra" })).toEqual({
      skipped: true,
      scheduledFor: EVENING,
    });
  });

  it.each([
    ["12:59", true],
    ["13:00", false],
    ["18:10", false],
  ])("at %s a tap opens the form instead: %s", (clock, opens) => {
    const slot = cardTakeSlot(
      evening("upcoming"),
      { nextDueAt: EVENING },
      at(clock),
    );
    expect(opensIntakeForm(slot)).toBe(opens);
  });

  it("records an as-needed take, which has no slot, directly", () => {
    expect(opensIntakeForm(null)).toBe(false);
  });

  it("says a take far ahead logs an extra dose, before the tap", () => {
    const now = at("11:59");
    vi.setSystemTime(now);
    const html = render(
      cardTakeSlot(evening("upcoming"), { nextDueAt: EVENING }, now),
    );
    expect(html).toContain("Take an extra dose");
    // The label says it; no line under the buttons repeats it.
    expect(html).not.toContain('data-slot="medication-intake-extra"');
    expect(html.trimEnd().endsWith("</button></div></div></div>")).toBe(true);
    expect(html).not.toMatch(/Take \(/);
  });

  it("says the time on both buttons when the card shows another dose", () => {
    const now = at("12:30");
    vi.setSystemTime(now);
    const slot = cardTakeSlot(
      { ...evening("upcoming"), pastOpenAt: "2026-11-21T08:00:00.000Z" },
      { nextDueAt: EVENING },
      now,
    );
    const html = render(slot);
    // The provider's default zone is Berlin, an hour ahead of the instant.
    expect(html).toMatch(/>Take \(09:00\sAM\)<\/button>/);
    expect(html).toMatch(/>Skip \(09:00\sAM\)<\/button>/);
  });

  it("keeps the one word when the take is pinned to the slot", () => {
    const now = at("16:00");
    vi.setSystemTime(now);
    const html = render(
      cardTakeSlot(evening("upcoming"), { nextDueAt: EVENING }, now),
    );
    expect(html).toMatch(/>Take<\/button>/);
    expect(html).not.toMatch(/early|title=/i);
  });
});
