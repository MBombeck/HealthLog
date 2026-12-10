import { DropdownMenu as DropdownMenuPrimitive } from "radix-ui";
import { describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";

import { renderWithApp } from "../../../../tests/browser/render";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../dropdown-menu";

/**
 * A pointer release that began outside an entry, the press that opened the
 * menu among them, never chooses that entry. Radix's own item does: when the
 * menu opens on a surface that is still moving, the entry that slid under the
 * pointer is chosen by the opening press.
 */
function release(element: Element) {
  element.dispatchEvent(
    new PointerEvent("pointerup", {
      bubbles: true,
      cancelable: true,
      pointerType: "mouse",
      button: 0,
    }),
  );
}

async function openMenu(
  screen: Awaited<ReturnType<typeof renderWithApp>>["screen"],
) {
  await userEvent.click(screen.getByRole("button", { name: "Open" }));
  await expect.element(screen.getByRole("menu")).toBeVisible();
}

describe("DropdownMenuItem and a release that began elsewhere", () => {
  it("Radix's own item is chosen by it (the behaviour guarded against)", async () => {
    const onSelect = vi.fn();
    const { screen } = await renderWithApp(
      <DropdownMenu>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuPrimitive.Item onSelect={onSelect}>
            Read
          </DropdownMenuPrimitive.Item>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await openMenu(screen);
    release(screen.getByRole("menuitem", { name: "Read" }).element());
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("ignores it, and a click still chooses the entry", async () => {
    const onSelect = vi.fn();
    const onPointerUp = vi.fn();
    const { screen } = await renderWithApp(
      <DropdownMenu>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuItem onSelect={onSelect} onPointerUp={onPointerUp}>
            Read
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await openMenu(screen);
    const item = screen.getByRole("menuitem", { name: "Read" });
    release(item.element());
    expect(onSelect).not.toHaveBeenCalled();
    expect(onPointerUp).toHaveBeenCalledTimes(1);
    await expect.element(screen.getByRole("menu")).toBeVisible();

    await userEvent.click(item);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("guards the checkbox entry the same way", async () => {
    const onCheckedChange = vi.fn();
    const { screen } = await renderWithApp(
      <DropdownMenu>
        <DropdownMenuTrigger>Open</DropdownMenuTrigger>
        <DropdownMenuContent>
          <DropdownMenuCheckboxItem
            checked={false}
            onCheckedChange={onCheckedChange}
          >
            Knee
          </DropdownMenuCheckboxItem>
        </DropdownMenuContent>
      </DropdownMenu>,
    );
    await openMenu(screen);
    release(screen.getByRole("menuitemcheckbox", { name: "Knee" }).element());
    expect(onCheckedChange).not.toHaveBeenCalled();
  });
});
