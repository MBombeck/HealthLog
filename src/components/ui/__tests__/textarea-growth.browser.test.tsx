/**
 * A note grows with its text; the page scrolls, not a box inside the field.
 *
 * A visit reason capped at `max-h-80` stopped at about thirteen lines and
 * scrolled inside (#2043). These run in a real browser, because the class of
 * bug is layout: a field whose `scrollHeight` exceeds its `clientHeight` is an
 * inner scroll box, whatever its classes say.
 */
import { useState } from "react";
import { describe, expect, it } from "vitest";
import { render } from "vitest-browser-react";
import { userEvent } from "vitest/browser";

import {
  EncounterForm,
  emptyDraft,
  type EncounterDraft,
} from "@/components/encounters/encounter-form";
import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { Textarea } from "../textarea";

const LONG_NOTE = Array.from(
  { length: 60 },
  (_, i) => `- Question ${i + 1}: lorem ipsum dolor sit amet`,
).join("\n");

function field(id: string): HTMLTextAreaElement {
  const el = document.getElementById(id);
  if (!(el instanceof HTMLTextAreaElement)) throw new Error(`no #${id}`);
  return el;
}

/** No inner scroll box: the field shows all of its content. */
function expectNoInnerScroll(el: HTMLTextAreaElement) {
  expect(el.scrollHeight).toBeLessThanOrEqual(el.clientHeight + 1);
}

function Controlled({ initial, grow }: { initial: string; grow?: boolean }) {
  const [value, setValue] = useState(initial);
  return (
    <div style={{ width: 358 }}>
      <Textarea
        id="note"
        rows={2}
        grow={grow}
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
    </div>
  );
}

describe("<Textarea> growth", () => {
  it("shows a sixty-line note in full, past any thirteen-line ceiling", async () => {
    await render(<Controlled initial={LONG_NOTE} />);
    const el = field("note");
    expectNoInnerScroll(el);
    expect(el.clientHeight).toBeGreaterThan(320 * 2);
  });

  it("grows while typing and shrinks again when the text is cleared", async () => {
    await render(<Controlled initial="" />);
    const el = field("note");
    const empty = el.offsetHeight;
    await userEvent.type(el, "one{Enter}two{Enter}three{Enter}four{Enter}five");
    expect(el.offsetHeight).toBeGreaterThan(empty);
    expectNoInnerScroll(el);
    await userEvent.clear(el);
    expect(el.offsetHeight).toBe(empty);
  });

  it("grows an uncontrolled field on input too", async () => {
    await render(
      <div style={{ width: 358 }}>
        <Textarea id="free" rows={2} />
      </div>,
    );
    const el = field("free");
    await userEvent.fill(el, LONG_NOTE);
    el.dispatchEvent(new Event("input", { bubbles: true }));
    expectNoInnerScroll(el);
  });

  it("keeps the new last line in view inside a scrolling body", async () => {
    function Body() {
      const [value, setValue] = useState("");
      return (
        <div id="body" style={{ width: 358, height: 200, overflowY: "auto" }}>
          <Textarea
            id="note"
            rows={2}
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </div>
      );
    }
    await render(<Body />);
    const el = field("note");
    await userEvent.type(el, "{Enter}".repeat(20) + "end");
    const body = document.getElementById("body")!.getBoundingClientRect();
    expect(el.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      body.bottom + 1,
    );
  });

  it("keeps a fixed box where a caller opts out", async () => {
    await render(<Controlled initial={LONG_NOTE} grow={false} />);
    const el = field("note");
    expect(el.scrollHeight).toBeGreaterThan(el.clientHeight);
  });
});

describe("visit form", () => {
  it("shows a long reason and outcome in full at phone width", async () => {
    stubFetch();
    function Form() {
      const [draft, setDraft] = useState<EncounterDraft>(
        emptyDraft("UTC", { reason: LONG_NOTE, outcome: LONG_NOTE }),
      );
      return (
        <div style={{ width: 358 }}>
          <EncounterForm
            draft={draft}
            onChange={setDraft}
            isEdit
            timeZone="UTC"
          />
        </div>
      );
    }
    await renderWithApp(<Form />);
    for (const id of ["encounter-reason", "encounter-outcome"]) {
      const el = field(id);
      expectNoInnerScroll(el);
      expect(el.clientHeight).toBeGreaterThan(320);
    }
  });
});
