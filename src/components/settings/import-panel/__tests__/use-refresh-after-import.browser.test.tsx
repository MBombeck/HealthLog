/**
 * An import job writes behind the page's back. Once it ends, the reads the
 * person visited before it are marked stale; a job that had already ended when
 * the card opened leaves them alone.
 */
import { useState } from "react";
import { expect, it } from "vitest";

import { queryKeys } from "@/lib/query-keys";

import {
  renderWithApp,
  testQueryClient,
} from "../../../../../tests/browser/render";
import { useRefreshAfterImport } from "../use-refresh-after-import";

type Job = Parameters<typeof useRefreshAfterImport>[0];

/** Whether the labs read is stale after the status answered these in turn. */
async function staleAfter(...jobs: Job[]): Promise<boolean> {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.labResults(), []);
  function Card() {
    const [step, setStep] = useState(0);
    useRefreshAfterImport(jobs[step]);
    return <button onClick={() => setStep(step + 1)}>{`step ${step}`}</button>;
  }
  const { screen } = await renderWithApp(<Card />, { queryClient });
  for (let i = 1; i < jobs.length; i++) {
    await screen.getByRole("button").click();
    await expect.element(screen.getByText(`step ${i}`)).toBeVisible();
  }
  return (
    queryClient.getQueryState(queryKeys.labResults())?.isInvalidated === true
  );
}

const running = { id: "job-2", ended: false };
const ended = { id: "job-2", ended: true };

it("refreshes when a job the card saw running ends", async () => {
  expect(await staleAfter(undefined, running, ended)).toBe(true);
});

it("refreshes when a job was over before the first poll saw it", async () => {
  expect(await staleAfter(undefined, null, ended)).toBe(true);
});

it("refreshes when the job after an earlier one ends", async () => {
  expect(await staleAfter({ id: "job-1", ended: true }, ended)).toBe(true);
});

it("leaves the reads alone for a job from an earlier visit", async () => {
  expect(await staleAfter(undefined, ended)).toBe(false);
});
