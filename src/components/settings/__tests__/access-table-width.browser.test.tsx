/**
 * The access list stays inside its card at every width: columns where they
 * fit, one line under the name where they do not. A real browser, because
 * the switch is a container query.
 */
import { describe, expect, it } from "vitest";
import { page } from "vitest/browser";

import { AccessTable, ScopeChips } from "@/components/settings/access-table";
import { Button } from "@/components/ui/button";

import { renderWithApp } from "../../../../tests/browser/render";

const list = (width: number) => (
  <div data-testid="card" style={{ width }}>
    <AccessTable
      caption="Tokens"
      columns={{
        owner: "Konto",
        name: "Name",
        access: "Zugriff",
        date: "Erstellt",
        meta: "Zuletzt genutzt",
        actions: "Aktionen",
      }}
      rows={[
        {
          id: "1",
          name: "iPhone im Wohnzimmer, zweites Gerät",
          owner: "somebody-with-a-long-name",
          access: (
            <ScopeChips
              permissions={["health:read", "health:write", "documents:write"]}
            />
          ),
          date: "31.12.2026",
          meta: "31.12.2026, 23:59",
          closed: false,
          menu: (
            <Button variant="ghost" size="icon-sm">
              x
            </Button>
          ),
        },
      ]}
      testId="table"
      rowTestId="row"
    />
  </div>
);

describe("AccessTable", () => {
  it.each([
    [288, false],
    [430, false],
    [640, false],
    [671, false],
    [672, true],
    [800, true],
    [1000, true],
  ])("fits a card of %i px, columns: %s", async (width, columns) => {
    await page.viewport(1440, 900);
    const { screen } = await renderWithApp(list(width));
    const card = screen.getByTestId("card").element();
    expect(card.scrollWidth).toBeLessThanOrEqual(card.clientWidth);
    const dates = screen
      .getByTestId("row")
      .element()
      .querySelectorAll<HTMLElement>("td");
    // Owner, access, created, last used, menu.
    expect(dates[2].offsetWidth > 0).toBe(columns);
    // The owner's column comes only where the name keeps its room.
    const name = screen.getByRole("rowheader").element() as HTMLElement;
    expect(name.offsetWidth).toBeGreaterThan(150);
  });
});
