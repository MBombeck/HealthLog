/**
 * The rows of a medication card, measured in a real layout: a dose state on
 * the next-intake row must not move that row or anything below it, the
 * placeholder's bar sits where the card's does, and the low-stock line takes
 * room only below the bar.
 */
import { expect, it } from "vitest";

import { MedicationCardBody } from "@/components/medications/card-parts/medication-card-body";
import { DoseStateLabel } from "@/components/medications/dose-state-label";
import { DOSE_STATES } from "@/lib/medications/dose-state/resolve";
import { renderWithApp } from "../../../../tests/browser/render";

type Body = Parameters<typeof MedicationCardBody>[0];

const WINDOW = { windowStart: "08:00", windowEnd: "20:00" };

const CARDS: Record<string, Partial<Body>> = {
  plain: {},
  overdue: { doseState: "overdue" },
  due: { doseState: "due", windowStatus: { status: "in_window", ...WINDOW } },
  loading: { compliance: null },
  low: { supplyNotice: "Supply: 3 doses" },
};

function Card({ id, ...over }: Partial<Body> & { id: string }) {
  return (
    <MedicationCardBody
      id={id}
      name="Ramipril"
      dose="5 mg"
      active
      href="/medications/m1"
      linkLabel="Open"
      stateBadges={null}
      headerActions={null}
      windowStatus={null}
      doseState="pending"
      nextLine="20:00"
      lastLine="Yesterday, 20:00"
      compliance={{ rate30: 88, longDays: 30 }}
      currentCycle={null}
      intakeLoading={null}
      onRecordIntake={() => {}}
      {...over}
    />
  );
}

/** Top edge of the text itself, not of the box around it. */
function textTop(root: Element, text: string): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    if (!walker.currentNode.textContent?.includes(text)) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    return range.getBoundingClientRect().top;
  }
  throw new Error(`no text "${text}"`);
}

function measure(id: string) {
  const card = document.querySelector(`[data-medication-id="${id}"]`)!;
  const top = card.getBoundingClientRect().top;
  const at = (y: number) => Math.round((y - top) * 10) / 10;
  return {
    next: at(textTop(card, "Next intake")),
    last: at(textTop(card, "Last intake")),
    bar: at(card.querySelector(".h-2")!.getBoundingClientRect().top),
    actions: at(
      card
        .querySelector('[data-slot="medication-intake-actions"]')!
        .getBoundingClientRect().top,
    ),
  };
}

it("keeps every row in place whatever the next-intake row says", async () => {
  await renderWithApp(
    <div style={{ width: 460 }}>
      {Object.entries(CARDS).map(([id, over]) => (
        <Card key={id} id={id} {...over} />
      ))}
    </div>,
  );
  const plain = measure("plain");
  for (const id of ["overdue", "due", "loading"]) {
    expect(measure(id), id).toEqual(plain);
  }
  const overdue = document.querySelector('[data-medication-id="overdue"]')!;
  expect(textTop(overdue, "Overdue")).toBeCloseTo(
    textTop(overdue, "Next intake"),
    0,
  );
  expect(textTop(overdue, "20:00")).toBeCloseTo(
    textTop(overdue, "Next intake"),
    0,
  );

  // The low-stock line only pushes what is below it.
  const { actions, ...above } = measure("low");
  expect(above).toEqual({
    next: plain.next,
    last: plain.last,
    bar: plain.bar,
  });
  expect(actions).toBeGreaterThan(plain.actions);
});

it("gives every dose state the line of plain text", async () => {
  await renderWithApp(
    <div className="text-sm">
      {DOSE_STATES.map((state) => (
        <div key={state} data-line className="flex items-baseline gap-3">
          <span>Label</span>
          <span>
            <DoseStateLabel state={state} />
          </span>
        </div>
      ))}
    </div>,
  );
  const lines = [...document.querySelectorAll("[data-line]")];
  expect(lines).toHaveLength(DOSE_STATES.length);
  for (const line of lines) {
    expect(line.getBoundingClientRect().height).toBe(20);
  }
});
