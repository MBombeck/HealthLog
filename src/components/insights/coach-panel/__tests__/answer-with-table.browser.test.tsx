/**
 * What leaves the bubble when an answer holds a table: the clipboard gets the
 * table as the model wrote it, the voice gets each value with its column.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { renderWithApp } from "../../../../../tests/browser/render";
import { AssistantMessageActions } from "../message-actions";

const ANSWER = [
  "**Your week:** metric:SLEEP_DURATION",
  "| Day | Sleep | |",
  "| --- | ---: | --- |",
  "| Mon | 7.5 h | good |",
  "| Tue | 6.0 h | |",
  "Tuesday was short.",
].join("\n");

const button = (root: HTMLElement, slot: string) =>
  root.querySelector<HTMLButtonElement>(`[data-slot="${slot}"]`)!;

describe("an answer with a table", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("is copied with its paragraphs and its rows", async () => {
    const write = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue(undefined);
    const { screen } = await renderWithApp(
      <AssistantMessageActions content={ANSWER} streaming={false} />,
    );
    button(screen.container, "coach-copy-message").click();
    await expect.poll(() => write.mock.calls.length).toBe(1);
    expect(write.mock.calls[0][0]).toBe(
      ANSWER.replace(" metric:SLEEP_DURATION", ""),
    );
  });

  it("is read aloud value by value, without the bars", async () => {
    const speak = vi
      .spyOn(window.speechSynthesis, "speak")
      .mockImplementation(() => {});
    const { screen } = await renderWithApp(
      <AssistantMessageActions content={ANSWER} streaming={false} />,
    );
    button(screen.container, "coach-read-aloud").click();
    expect(speak.mock.calls[0][0].text).toBe(
      [
        "Your week:",
        "Day: Mon, Sleep: 7.5 h, good.",
        "Day: Tue, Sleep: 6.0 h.",
        "Tuesday was short.",
      ].join("\n"),
    );
  });
});
