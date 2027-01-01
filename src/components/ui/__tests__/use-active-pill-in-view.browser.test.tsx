import { useRef } from "react";
import { describe, expect, it } from "vitest";

import { renderWithApp } from "../../../../tests/browser/render";
import { SubNavLink, SubNavRow } from "../sub-nav";
import { useActivePillInView } from "../use-active-pill-in-view";

const PAGES = Array.from({ length: 14 }, (_, i) => `page-${i}`);

function Strip({ current }: { current: string }) {
  const row = useRef<HTMLDivElement | null>(null);
  useActivePillInView(row, current);
  return (
    <div style={{ width: 300 }}>
      <SubNavRow ref={row} data-testid="row">
        {PAGES.map((page) => (
          <SubNavLink key={page} href={`/${page}`} active={page === current}>
            {page}
          </SubNavLink>
        ))}
      </SubNavRow>
    </div>
  );
}

/** The current pill's edges, measured from the row's left edge. */
function currentPill() {
  const row = document.querySelector<HTMLElement>('[data-testid="row"]')!;
  const pill = row.querySelector<HTMLElement>('[aria-current="page"]')!;
  const from = row.getBoundingClientRect().left;
  const box = pill.getBoundingClientRect();
  return { left: box.left - from, right: box.right - from, width: 300, row };
}

describe("useActivePillInView", () => {
  it.each(["page-9", "page-13"])("opens the row on %s", async (current) => {
    await renderWithApp(<Strip current={current} />);
    const { left, right, width } = currentPill();
    expect(left).toBeGreaterThanOrEqual(32);
    expect(right).toBeLessThanOrEqual(width + 8);
  });

  it("leaves the row at its start for a pill that stands there", async () => {
    await renderWithApp(<Strip current="page-0" />);
    expect(currentPill().row.scrollLeft).toBe(0);
  });

  it("leaves the row at its start for a later pill that is in view", async () => {
    await renderWithApp(<Strip current="page-1" />);
    const { left, right, width, row } = currentPill();
    expect(left).toBeGreaterThan(40);
    expect(right).toBeLessThan(width);
    expect(row.scrollLeft).toBe(0);
  });
});
