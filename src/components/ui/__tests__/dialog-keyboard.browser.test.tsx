/**
 * The on-screen keyboard covers the lower part of the window and leaves
 * `position: fixed` where it was. Every centred dialog then stays inside what
 * is visible: its content scrolls and its buttons stay in reach. A real
 * browser, because the rule is geometry.
 */
import type { ReactNode } from "react";
import { describe, expect, it, onTestFinished } from "vitest";
import { page } from "vitest/browser";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ResponsiveSheet } from "@/components/ui/responsive-sheet";
import { trackKeyboardInset } from "@/lib/pwa/keyboard-inset";

import { renderWithApp } from "../../../../tests/browser/render";

const LONG = "What goes and what stays, told at length. ".repeat(12);

const field = <input aria-label="Field" className="h-11 w-full border" />;

const DIALOGS: [name: string, node: ReactNode][] = [
  [
    "AlertDialog",
    <AlertDialog key="a" open>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Question</AlertDialogTitle>
          <AlertDialogDescription>{LONG}</AlertDialogDescription>
        </AlertDialogHeader>
        {field}
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction>Go on</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>,
  ],
  [
    "Dialog with its footer in a form",
    <Dialog key="d" open>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Question</DialogTitle>
          <DialogDescription>{LONG}</DialogDescription>
        </DialogHeader>
        <form className="space-y-4">
          {field}
          <DialogFooter>
            <Button type="button">Go on</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>,
  ],
  [
    "ResponsiveSheet as a dialog",
    <ResponsiveSheet
      key="r"
      open
      onOpenChange={() => {}}
      title="Question"
      footer={<Button type="button">Go on</Button>}
    >
      <p className="shrink-0">{LONG}</p>
      {field}
    </ResponsiveSheet>,
  ],
];

/** Stands in for the browser's visual viewport, which a test cannot shrink. */
class Viewport extends EventTarget {
  height = window.innerHeight;
  offsetTop = 0;
  scale = 1;
}

function keyboard(covered: number, pan = 0) {
  const viewport = new Viewport();
  onTestFinished(
    trackKeyboardInset(
      {
        innerHeight: window.innerHeight,
        visualViewport: viewport as unknown as VisualViewport,
      },
      document.documentElement,
    ),
  );
  viewport.height = window.innerHeight - covered;
  viewport.offsetTop = pan;
  viewport.dispatchEvent(new Event("resize"));
  return { top: pan, bottom: pan + viewport.height };
}

const box = (el: Element) => el.getBoundingClientRect();

describe.each(DIALOGS)("%s", (_name, node) => {
  it.each([
    // [width, height, keyboard, pan]; the last one is a phone held sideways.
    [800, 700, 330, 0],
    [800, 700, 330, 120],
    [844, 390, 200, 0],
  ])("%i x %i under a keyboard of %i, panned by %i", async (w, h, k, pan) => {
    await page.viewport(w, h);
    const { screen } = await renderWithApp(node);
    const button = screen.getByRole("button", { name: "Go on" }).element();
    const input = screen.getByLabelText("Field").element() as HTMLElement;
    const panel = document.querySelector("[data-dialog-panel]")!;
    // The dialog places the focus itself as it opens; the tap comes after.
    await new Promise((done) => setTimeout(done, 100));
    input.focus();
    const visible = keyboard(k, pan);

    // Polled: the panel takes its new height over a short transition.
    await expect
      .poll(() => ({
        panelInside:
          box(panel).top >= visible.top && box(panel).bottom <= visible.bottom,
        buttonInside:
          box(button).top > box(panel).top &&
          box(button).bottom <= box(panel).bottom,
        // Neither cut off above nor behind the buttons.
        fieldInside:
          box(input).top >= box(panel).top &&
          box(input).bottom <= box(button).top,
      }))
      .toEqual({ panelInside: true, buttonInside: true, fieldInside: true });
  });
});

it("leaves the footer where a plain row stands in a dialog that fits", async () => {
  await page.viewport(800, 900);
  const { screen } = await renderWithApp(DIALOGS[0][1]);
  const panel = document.querySelector("[data-dialog-panel]")!;
  const footer = panel.querySelector('[data-slot="alert-dialog-footer"]')!;
  const button = screen.getByRole("button", { name: "Go on" }).element();
  const input = screen.getByLabelText("Field").element();
  // Polled: the dialog grows to its size as it opens. One gap above the
  // buttons, the panel's padding (and its border) below them.
  await expect
    .poll(() =>
      [
        box(panel).bottom - box(footer).bottom,
        box(button).top - box(input).bottom,
        box(panel).bottom - box(button).bottom,
      ].map(Math.round),
    )
    .toEqual([1, 16, 25]);
});

it("a question longer than the window keeps its buttons on screen", async () => {
  await page.viewport(390, 300);
  const { screen } = await renderWithApp(DIALOGS[0][1]);
  const button = screen.getByRole("button", { name: "Go on" }).element();
  expect(box(button).bottom).toBeLessThanOrEqual(300);
  expect(box(button).top).toBeGreaterThan(0);
});
