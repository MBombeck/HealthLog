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
import { useImportJob } from "../use-refresh-after-import";

type Status = Parameters<typeof useImportJob>[0];

/** Whether the labs read is stale after the status answered these in turn. */
async function staleAfter(...jobs: Status[]): Promise<boolean> {
  const queryClient = testQueryClient();
  queryClient.setQueryData(queryKeys.labResults(), []);
  function Card() {
    const [step, setStep] = useState(0);
    useImportJob(jobs[step], ["done", "failed"]);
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

const none = { job: null };
const running = { job: { jobId: "job-2", status: "active" } };
const ended = { job: { jobId: "job-2", status: "done" } };
const earlier = { job: { jobId: "job-1", status: "done" } };

it("refreshes when a job the card saw running ends", async () => {
  expect(await staleAfter(undefined, running, ended)).toBe(true);
});

it("refreshes when a job was over before the first poll saw it", async () => {
  expect(await staleAfter(undefined, none, ended)).toBe(true);
});

it("refreshes when the job after an earlier one ends", async () => {
  expect(await staleAfter(earlier, ended)).toBe(true);
});

it("leaves the reads alone for a job from an earlier visit", async () => {
  expect(await staleAfter(undefined, ended)).toBe(false);
});
