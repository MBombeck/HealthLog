/**
 * Once the delete is sent there is nothing left to undo: the Undo toast goes
 * with it, also when the page is hidden before the toast's own time is up.
 */
import { Toaster } from "sonner";
import { expect, it } from "vitest";

import { useDeleteCoachConversationWithUndo } from "../use-coach";

import { stubFetch } from "../../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../../tests/browser/render";

function DeleteButton() {
  const { requestDelete } = useDeleteCoachConversationWithUndo();
  return <button onClick={() => requestDelete("c1")}>Delete</button>;
}

const toasts = () => document.querySelectorAll("[data-sonner-toast]").length;

it("takes the Undo toast down when the delete goes out", async () => {
  const net = stubFetch().on("DELETE", "/api/insights/chat/c1", {
    data: { deleted: true },
  });
  const { screen } = await renderWithApp(
    <>
      <DeleteButton />
      <Toaster />
    </>,
  );
  screen.container.querySelector("button")!.click();
  await expect.poll(toasts).toBe(1);
  expect(net.requests).toHaveLength(0);

  window.dispatchEvent(new Event("pagehide"));
  await expect.poll(() => net.requests.length).toBeGreaterThan(0);
  await expect.poll(toasts).toBe(0);
});
