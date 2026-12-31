/**
 * The layout follows the room a component has, not the window. A real
 * browser, because the answer is a measured width.
 */
import { expect, it } from "vitest";
import { page } from "vitest/browser";

import { useHasRoom } from "../use-has-room";
import { renderWithApp } from "../../../tests/browser/render";

function Probe() {
  const [ref, hasRoom] = useHasRoom(52);
  return (
    <div ref={ref} data-testid="probe">
      {hasRoom ? "table" : "list"}
    </div>
  );
}

it("shows the table from 52rem of its own width and the list below that", async () => {
  await page.viewport(1440, 900);
  const { screen } = await renderWithApp(
    <div data-testid="column" style={{ width: 720 }}>
      <Probe />
    </div>,
  );
  const probe = screen.getByTestId("probe");
  const column = screen.getByTestId("column").element() as HTMLElement;
  // The window is wide; the column beside a sidebar is not.
  await expect.element(probe).toHaveTextContent("list");

  column.style.width = "832px";
  await expect.element(probe).toHaveTextContent("table");

  // Not laid out says nothing about the room.
  column.style.display = "none";
  column.style.width = "300px";
  await new Promise((done) => setTimeout(done, 100));
  expect(probe.element().textContent).toBe("table");
});
