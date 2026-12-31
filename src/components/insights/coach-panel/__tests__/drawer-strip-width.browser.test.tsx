/**
 * The strip above the drawer's thread holds three controls on the narrowest
 * phone: conversations, New conversation, sources. A real browser, because
 * the labels decide the width and a container query decides the labels.
 */
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";

import { renderWithApp } from "../../../../../tests/browser/render";
import { CoachDrawerBody } from "../coach-drawer-body";
import { NewChatButton } from "../new-chat-button";

it.each([
  [320, false],
  [390, true],
])("fits the strip at %i px", async (width, labelled) => {
  await page.viewport(width, 640);
  const { screen } = await renderWithApp(
    <CoachDrawerBody
      thread={null}
      composer={null}
      newChat={<NewChatButton onNewChat={vi.fn()} />}
      onHistoryClick={vi.fn()}
      onOpenSourcesTray={vi.fn()}
    />,
    { locale: "de" },
  );
  const strip = screen.container.querySelector(
    '[data-slot="coach-drawer-rail-tray-strip"]',
  )!;
  expect(strip.querySelectorAll("button")).toHaveLength(3);
  expect(strip.scrollWidth).toBe(strip.clientWidth);
  const label = strip.querySelector("button span")!;
  expect(label.getBoundingClientRect().width > 0).toBe(labelled);
});
