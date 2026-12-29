/**
 * A write whose call sites show nothing of their own says that it failed. A
 * refused "done" on a check-up, a delete in a list or a switch looked like no
 * tap at all; the offline case was the only one anybody heard of.
 */
import { useMutation } from "@tanstack/react-query";
import { describe, expect, it } from "vitest";

import { FailedMutationToaster } from "@/components/providers";
import { Toaster } from "@/components/ui/sonner";
import { apiPost } from "@/lib/api/api-fetch";
import { TOASTS_ERROR } from "@/lib/api/mutation-feedback";

import { stubFetch } from "../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../tests/browser/render";

function Write({ meta }: { meta?: typeof TOASTS_ERROR }) {
  const write = useMutation({ meta, mutationFn: () => apiPost("/api/write") });
  return (
    <>
      <button onClick={() => write.mutate()}>go</button>
      <output>{write.status}</output>
      <FailedMutationToaster />
      <Toaster />
    </>
  );
}

describe("<FailedMutationToaster>", () => {
  it.each([
    // First, because sonner keeps a toast across renders.
    ["leaves a write to its own call site", undefined, 0],
    ["says it for a write that shows nothing itself", TOASTS_ERROR, 1],
  ])("%s", async (_, meta, toasts) => {
    stubFetch().on("POST", "/api/write", { status: 500, error: "boom" });
    const { screen } = await renderWithApp(<Write meta={meta} />);
    await screen.getByText("go").click();
    await expect.element(screen.getByText("error")).toBeInTheDocument();
    await expect
      .poll(() => document.querySelectorAll("[data-sonner-toast]").length)
      .toBe(toasts);
  });
});
