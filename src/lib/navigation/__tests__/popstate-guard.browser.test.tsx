/**
 * A guard registered long after the router's listener still answers first,
 * and stops the event before the router sees it.
 */
import { expect, it } from "vitest";

import { guardPopState, installPopStateGuards } from "../popstate-guard";

it("lets a late guard stop the event before the router's listener", () => {
  installPopStateGuards();
  let router = 0;
  const onPop = () => void (router += 1);
  window.addEventListener("popstate", onPop);

  let second = 0;
  const release = guardPopState((event) => event.stopImmediatePropagation());
  const releaseSecond = guardPopState(() => void (second += 1));
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect([router, second]).toEqual([0, 0]);

  release();
  window.dispatchEvent(new PopStateEvent("popstate"));
  expect([router, second]).toEqual([1, 1]);

  releaseSecond();
  window.removeEventListener("popstate", onPop);
});
