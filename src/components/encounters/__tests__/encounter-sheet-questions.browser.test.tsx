/**
 * Save in the visit sheet beside a question still on its way.
 *
 * The questions go out on their own as they are typed, and the visit's own
 * edit can lock the list. Sent side by side, the edit won often enough and the
 * question was refused after the sheet had closed over its text. The stand-in
 * server here locks for real: a question that arrives after the visit is
 * attended is a 409.
 */
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import type { Encounter } from "@/hooks/use-encounters";
import { EncounterSheet } from "../encounter-sheet";

const PLANE = "Can I travel by plane?";

const visit = {
  id: "v1",
  occurredAt: "2027-01-14T09:30:00.000Z",
  status: "PLANNED",
  kind: "SPECIALIST",
  practitioner: null,
  reason: null,
  outcome: null,
  bodySite: null,
  laterality: null,
  reminderNextDueAt: null,
  questions: [],
  questionsRevision: "r0",
  links: { documents: [], labResults: [], conditions: [] },
} as unknown as Encounter;

/** A slow question route and a quick visit edit over one stored visit. */
function server({
  over = false,
  down = 0,
  answer = () => new Promise<void>((resolve) => setTimeout(resolve, 150)),
} = {}) {
  // `over`: another device marked the visit done after this sheet opened.
  let status = over ? "DONE" : "PLANNED";
  let first = true;
  const questions: Array<{ id: string; text: string; done: boolean }> = [];
  const net = stubFetch();
  const stored = () => ({ ...visit, status, questions: [...questions] });
  net.on("GET", "/api/encounters/v1", () => {
    const read = first ? { ...stored(), status: "PLANNED" } : stored();
    first = false;
    return { data: read };
  });
  net.on("POST", "/api/encounters/v1/questions", async ({ body }) => {
    await answer();
    if (down-- > 0) return { status: 503, error: "later" };
    if (status !== "PLANNED") {
      return {
        status: 409,
        error: "Questions can only be changed while the visit is planned",
        meta: { errorCode: "encounter.questions-locked" },
      };
    }
    const { text } = body as { text: string };
    questions.push({ id: `q${questions.length}`, text, done: false });
    return {
      status: 201,
      data: { questions: [...questions], questionsRevision: "r1" },
    };
  });
  net.on("PATCH", "/api/encounters/v1", ({ body }) => {
    status = (body as { status: string }).status;
    return { data: stored() };
  });
  return { net, questions };
}

async function open() {
  const onOpenChange = vi.fn();
  await renderWithApp(
    <EncounterSheet open onOpenChange={onOpenChange} encounter={visit} />,
  );
  await page.getByLabelText("Status").selectOptions("DONE");
  await page.getByRole("textbox", { name: "Add a question" }).fill(PLANE);
  return onOpenChange;
}

const save = () => page.getByRole("button", { name: "Save", exact: true });

describe("<EncounterSheet> with a question under way", () => {
  it("stores the question first, then the visit", async () => {
    const { net, questions } = server();
    const onOpenChange = await open();
    await userEvent.click(save());
    await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
    expect(questions.map((q) => q.text)).toEqual([PLANE]);
    const writes = net.requests.filter((r) => r.method !== "GET");
    expect(writes.map((r) => r.method)).toEqual(["POST", "PATCH"]);
  });

  it("stores it when the tap on Save does not take the focus", async () => {
    // Safari on a phone leaves the field focused when a button is tapped.
    const { questions } = server();
    const onOpenChange = await open();
    (save().element() as HTMLButtonElement).click();
    await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
    expect(questions.map((q) => q.text)).toEqual([PLANE]);
  });

  it("sends a refused question again on the next Save", async () => {
    // The connection dropped: the text is back in a field nobody is in, and
    // the natural next step is Save once more.
    const { net, questions } = server({ down: 1 });
    const onOpenChange = await open();
    await userEvent.click(save());
    await expect
      .element(page.getByRole("textbox", { name: "Add a question" }))
      .toHaveValue(PLANE);
    expect(net.calls("PATCH", "/api/encounters/v1")).toHaveLength(0);
    await userEvent.click(save());
    await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
    expect(questions.map((q) => q.text)).toEqual([PLANE]);
  });

  it("stays open over the text when the visit ended elsewhere, until it is discarded", async () => {
    const { net } = server({ over: true });
    const onOpenChange = await open();
    await userEvent.click(save());
    // The visit was read again, so the field is gone and the words are not.
    await expect
      .element(page.getByRole("textbox", { name: "Add a question" }))
      .not.toBeInTheDocument();
    await expect.element(page.getByText(PLANE)).toBeVisible();
    // Another Save does not close the sheet over them either.
    await userEvent.click(save());
    await expect.element(save()).toBeEnabled();
    await expect.element(page.getByText(PLANE)).toBeVisible();
    expect(net.calls("PATCH", "/api/encounters/v1")).toHaveLength(0);
    expect(onOpenChange).not.toHaveBeenCalled();

    await userEvent.click(page.getByRole("button", { name: "Discard" }));
    await expect.element(page.getByText(PLANE)).not.toBeInTheDocument();
    await userEvent.click(save());
    await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
  });

  it("asks before it closes over a question that is not stored", async () => {
    // The refusal arrives when the test says so: on a slow machine a timer ran
    // out before the first Escape, and leaving the field sent the words again.
    let refuse = () => {};
    const refused = new Promise<void>((resolve) => (refuse = resolve));
    const { net } = server({ down: 1, answer: () => refused });
    const onOpenChange = vi.fn();
    await renderWithApp(
      <EncounterSheet open onOpenChange={onOpenChange} encounter={visit} />,
    );
    const field = page.getByRole("textbox", { name: "Add a question" });
    const asked = page.getByRole("alertdialog");
    await field.fill(PLANE);
    await userEvent.keyboard("{Enter}");
    // Still on its way: the field is empty and nothing is stored yet.
    await userEvent.keyboard("{Escape}");
    await expect.element(asked).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.element(asked).not.toBeInTheDocument();
    // Refused: the words are back in the field.
    refuse();
    await expect.element(field).toHaveValue(PLANE);
    expect(net.calls("POST", "/api/encounters/v1/questions")).toHaveLength(1);
    await userEvent.keyboard("{Escape}");
    await expect.element(asked).toBeVisible();
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("closes at once when every question is stored", async () => {
    const { questions } = server();
    const onOpenChange = vi.fn();
    await renderWithApp(
      <EncounterSheet open onOpenChange={onOpenChange} encounter={visit} />,
    );
    await page.getByRole("textbox", { name: "Add a question" }).fill(PLANE);
    await userEvent.keyboard("{Enter}");
    await expect
      .element(page.getByRole("checkbox", { name: PLANE }))
      .toBeVisible();
    await userEvent.keyboard("{Escape}");
    await expect.poll(() => onOpenChange.mock.calls).toEqual([[false]]);
    expect(questions).toHaveLength(1);
  });
});
