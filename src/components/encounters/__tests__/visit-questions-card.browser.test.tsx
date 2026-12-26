/**
 * The questions card of a visit, against a stand-in for the item routes that
 * keeps its own list, so what the card shows is what the server answered.
 *
 * Runs in a real browser because two of the rules are layout and focus facts:
 * a long question is shown whole, and the row ticks wherever it is tapped.
 */
import type { QueryClient } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { queryKeys } from "@/lib/query-keys";
import type { Encounter } from "@/hooks/use-encounters";
import { VisitQuestionsCard } from "../visit-questions-card";

const LONG =
  "Can I keep taking the tablet in the evening, or does it have to be the morning when I also take the other one, and what if I forget it?\nAnd on travel days?";

const question = (id: string, text: string, done = false) => ({
  id,
  text,
  done,
});

function visit(over: Partial<Encounter> = {}): Encounter {
  return {
    id: "v1",
    occurredAt: "2027-01-14T09:30:00.000Z",
    status: "PLANNED",
    kind: "SPECIALIST",
    questions: [question("a", LONG), question("b", "Blood test?")],
    questionsRevision: "r0",
    ...over,
  } as Encounter;
}

/** The item routes over one list, and the detail read that shows it. */
function server(start: Encounter) {
  let status = start.status;
  let questions = [...(start.questions ?? [])];
  let revision = 0;
  const net = stubFetch();
  const answer = () => ({
    data: { questions: [...questions], questionsRevision: `r${revision}` },
  });
  net.on("GET", "/api/encounters/v1", () => ({
    data: { ...start, status, ...answer().data },
  }));
  net.on("POST", "/api/encounters/v1/questions", ({ body }) => {
    revision += 1;
    questions.push(
      question(`n${revision}`, (body as { text: string }).text.trim()),
    );
    return { status: 201, ...answer() };
  });
  net.on(
    "PATCH",
    /^\/api\/encounters\/v1\/questions\//,
    async ({ path, body }) => {
      // Long enough for a second tap to land while the first is under way.
      await new Promise((resolve) => setTimeout(resolve, 60));
      const id = path.split("/").at(-1);
      revision += 1;
      questions = questions.map((q) =>
        q.id === id ? { ...q, ...(body as object) } : q,
      );
      return answer();
    },
  );
  return Object.assign(net, {
    /** What another device does to the visit. */
    elsewhere(
      change: (list: typeof questions) => typeof questions,
      to = status,
    ) {
      questions = change(questions);
      status = to;
      revision += 1;
    },
  });
}

const box = (name: string) => page.getByRole("checkbox", { name });
const render = (encounter: Encounter) =>
  renderWithApp(
    <div style={{ width: 340 }}>
      <VisitQuestionsCard encounter={encounter} />
    </div>,
  );

describe("<VisitQuestionsCard>", () => {
  it("shows a long question whole and ticks from its text", async () => {
    const net = server(visit());
    await render(visit());
    const long = page.getByText(/what if I forget it/);
    await expect.element(long).toBeVisible();
    const label = long.element();
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth + 1);
    expect(label.getBoundingClientRect().height).toBeGreaterThan(60);

    await userEvent.click(page.getByText("Blood test?"));
    await expect.element(box("Blood test?")).toBeChecked();
    expect(
      net.calls("PATCH", "/api/encounters/v1/questions/b")[0].body,
    ).toEqual({ done: true });
  });

  it("keeps every one of three quick ticks", async () => {
    const start = visit({
      questions: ["one", "two", "three"].map((text) => question(text, text)),
    });
    server(start);
    await render(start);
    for (const name of ["one", "two", "three"]) {
      await userEvent.click(page.getByText(name));
      for (const ticked of ["one", "two", "three"].slice(
        0,
        ["one", "two", "three"].indexOf(name) + 1,
      )) {
        await expect.element(box(ticked)).toBeChecked();
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    for (const name of ["one", "two", "three"]) {
      await expect.element(box(name)).toBeChecked();
    }
  });

  it("adds one question per Enter and gives a refused one back", async () => {
    const net = server(visit());
    await render(visit());
    const field = page.getByRole("textbox", { name: "Add a question" });
    await field.fill("Can I travel by plane?");
    await userEvent.keyboard("{Enter}{Enter}");
    await expect.element(box("Can I travel by plane?")).toBeVisible();
    await expect.element(field).toHaveValue("");
    expect(net.calls("POST", "/api/encounters/v1/questions")).toHaveLength(1);

    net.on("POST", "/api/encounters/v1/questions", {
      status: 422,
      error: "A visit holds at most 50 questions",
      meta: { errorCode: "encounter.questions-limit" },
    });
    await field.fill("One more");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("One more");
  });

  it("sends a question again under the same id until it is stored", async () => {
    const net = server(visit());
    await render(visit());
    const field = page.getByRole("textbox", { name: "Add a question" });
    const sent = () =>
      net
        .calls("POST", "/api/encounters/v1/questions")
        .map(({ body }) => body as { text: string; externalId?: string });
    // A gateway gave up, and nobody knows whether the question was stored.
    net.on("POST", "/api/encounters/v1/questions", {
      status: 502,
      error: "Bad gateway",
    });
    await field.fill("Can I travel by plane?");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("Can I travel by plane?");
    net.on("POST", "/api/encounters/v1/questions", {
      status: 200,
      data: { questions: [], questionsRevision: "r1" },
    });
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("");
    await expect.poll(() => sent().length).toBe(2);
    // Stored now: the same words typed once more are another question.
    await field.fill("Can I travel by plane?");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => sent().length).toBe(3);
    const [first, again, another] = sent().map((body) => body.externalId);
    expect(first).toEqual(expect.any(String));
    expect(again).toBe(first);
    expect(another).not.toBe(first);
  });

  it("stores a typed question when its field is left", async () => {
    const net = server(visit());
    await render(visit());
    await page
      .getByRole("textbox", { name: "Add a question" })
      .fill("Can I travel by plane?");
    await userEvent.tab();
    await userEvent.tab();
    await expect.element(box("Can I travel by plane?")).toBeVisible();
    expect(net.calls("POST", "/api/encounters/v1/questions")).toHaveLength(1);
  });

  it("edits one question from its menu", async () => {
    const net = server(visit());
    await render(visit());
    const menus = page.getByRole("button", { name: "More options" });
    await userEvent.click(menus.nth(1));
    await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
    const field = page.getByRole("textbox", {
      name: "Questions for the visit",
    });
    await expect.element(field).toHaveFocus();
    await field.fill("Is a new blood test needed?");
    await userEvent.keyboard("{Enter}");
    await expect.element(box("Is a new blood test needed?")).toBeVisible();
    expect(
      net.calls("PATCH", "/api/encounters/v1/questions/b")[0].body,
    ).toEqual({ text: "Is a new blood test needed?" });
  });

  describe("keeps typed words no field can take any more", () => {
    const LATE = "Can I travel by plane?";
    const field = () => page.getByRole("textbox", { name: "Add a question" });
    const refresh = (client: QueryClient) =>
      client.invalidateQueries({ queryKey: queryKeys.encounters() });
    const kept = () =>
      document.querySelector('[data-slot="visit-question-stranded"]')
        ?.textContent;

    it("when the visit ended before the question was sent", async () => {
      const none = visit({ questions: [] });
      const net = server(none);
      const { queryClient } = await render(none);
      await field().fill(LATE);
      net.elsewhere((list) => list, "DONE");
      await refresh(queryClient);
      await expect.element(field()).not.toBeInTheDocument();
      expect(kept()).toContain(LATE);
      expect(kept()).toContain(
        "Questions can only be changed while the visit is planned.",
      );
    });

    it("when another device filled the list", async () => {
      const net = server(visit());
      const { queryClient } = await render(visit());
      await field().fill(LATE);
      net.elsewhere(() =>
        Array.from({ length: 50 }, (_, i) => question(`f${i}`, `No. ${i}`)),
      );
      await refresh(queryClient);
      await expect.poll(kept).toContain(LATE);
      expect(kept()).toContain("at most 50 questions");
    });

    it("when another device deleted the question being edited", async () => {
      const net = server(visit());
      const { queryClient } = await render(visit());
      await userEvent.click(
        page.getByRole("button", { name: "More options" }).nth(1),
      );
      await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
      await page
        .getByRole("textbox", { name: "Questions for the visit" })
        .fill(LATE);
      net.elsewhere((list) => list.filter((q) => q.id !== "b"));
      await refresh(queryClient);
      await expect.poll(kept).toContain(LATE);
      expect(kept()).toContain("no longer exists");
    });

    it("until they are copied", async () => {
      const written: string[] = [];
      const write = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockRejectedValueOnce(new Error("denied"))
        .mockImplementation(async (text) => void written.push(text));
      try {
        const net = server(visit());
        const { queryClient } = await render(visit());
        await field().fill(LATE);
        net.elsewhere((list) => list, "DONE");
        await refresh(queryClient);
        await expect.poll(kept).toContain(LATE);
        const copy = page.getByRole("button", { name: "Copy" });
        await userEvent.click(copy);
        await expect.poll(() => write.mock.calls.length).toBe(1);
        expect(kept()).toContain(LATE);
        await userEvent.click(copy);
        await expect.poll(kept).toBeUndefined();
        expect(written).toEqual([LATE]);
      } finally {
        write.mockRestore();
      }
    });

    it("keeps a refused question beside the one typed after it", async () => {
      const net = server(visit());
      await render(visit());
      net.on("POST", "/api/encounters/v1/questions", async () => {
        await new Promise((resolve) => setTimeout(resolve, 200));
        return { status: 503, error: "later" };
      });
      await field().fill("First?");
      await userEvent.keyboard("{Enter}");
      await field().fill("Second?");
      await expect.element(field()).toHaveValue("First? Second?");
    });
  });

  it("keeps a refused edit while another question is edited", async () => {
    const net = server(visit());
    let down = true;
    const stored = visit().questions!;
    net.on("PATCH", "/api/encounters/v1/questions/b", ({ body }) => {
      if (down) return { status: 503, error: "later" };
      const { text } = body as { text: string };
      return {
        data: {
          questions: [stored[0], { ...stored[1], text }],
          questionsRevision: "r9",
        },
      };
    });
    await render(visit());
    const edit = async (row: number) => {
      await userEvent.click(
        page.getByRole("button", { name: "More options" }).nth(row),
      );
      await userEvent.click(page.getByRole("menuitem", { name: "Edit" }));
    };
    const fields = page.getByRole("textbox", {
      name: "Questions for the visit",
    });
    await edit(1);
    await fields.fill("Blood test before breakfast?");
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(() => net.calls("PATCH", "/api/encounters/v1/questions/b").length)
      .toBe(1);
    // The one menu left belongs to the other question.
    await edit(0);
    await expect.element(fields.nth(0)).toHaveValue(LONG);
    await expect
      .element(fields.nth(1))
      .toHaveValue("Blood test before breakfast?");

    down = false;
    await userEvent.click(fields.nth(1));
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(
        () => net.calls("PATCH", "/api/encounters/v1/questions/b").at(-1)?.body,
      )
      .toEqual({ text: "Blood test before breakfast?" });
    await expect.element(fields).not.toBeInTheDocument();
  });

  it("sends a question deleted since as a new one on the next try", async () => {
    const net = server(visit());
    await render(visit());
    const field = page.getByRole("textbox", { name: "Add a question" });
    net.on("POST", "/api/encounters/v1/questions", {
      status: 410,
      error: "This entry was deleted in HealthLog",
      meta: { errorCode: "encounter.question.deleted_in_healthlog" },
    });
    await field.fill("Can I travel by plane?");
    await userEvent.keyboard("{Enter}");
    await expect.element(field).toHaveValue("Can I travel by plane?");
    await userEvent.keyboard("{Enter}");
    const ids = () =>
      net
        .calls("POST", "/api/encounters/v1/questions")
        .map(({ body }) => (body as { externalId: string }).externalId);
    await expect.poll(() => ids().length).toBe(2);
    expect(ids()[1]).not.toBe(ids()[0]);
  });

  it("stands still once the visit is over, and is absent without a list", async () => {
    server(visit({ status: "DONE" }));
    const { screen } = await render(visit({ status: "DONE" }));
    await expect.element(box("Blood test?")).toBeDisabled();
    expect(page.getByRole("textbox").elements()).toHaveLength(0);
    expect(
      document.querySelector('[data-slot="visit-question-menu"]'),
    ).toBeNull();
    await screen.unmount();

    const none = visit({ status: "DONE", questions: [] });
    server(none);
    await render(none);
    expect(document.querySelector('[data-slot="visit-questions"]')).toBeNull();
  });
});
