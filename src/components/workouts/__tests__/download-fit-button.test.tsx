/**
 * The FIT download shows where its route answers: on the person's own record
 * and for the guardian of a managed profile, not for a delegate, whom the
 * route refuses.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ caps: {} as Record<string, unknown> }));

vi.mock("@/hooks/use-record-capabilities", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-record-capabilities")>()),
  useRecordCapabilities: () => h.caps,
}));
vi.mock("@/lib/i18n/context", () => ({
  useTranslations: () => ({ t: (key: string) => key }),
}));

import { DownloadFitButton } from "../download-fit-button";

const render = (workout = { source: "GARMIN", externalId: "123" }) =>
  renderToStaticMarkup(
    <DownloadFitButton workout={{ id: "w1", ...workout }} />,
  );

describe("DownloadFitButton", () => {
  beforeEach(() => {
    h.caps = { inSharedRecord: false };
  });

  it("offers the file on the person's own record", () => {
    expect(render()).toContain("/api/export/workouts/w1/fit");
    expect(render({ source: "APPLE_HEALTH", externalId: "123" })).toBe("");
  });

  it("offers it to the guardian of a managed profile", () => {
    h.caps = {
      inSharedRecord: true,
      recordKind: "managed",
      level: "manage",
      sections: null,
    };
    expect(render()).toContain("/api/export/workouts/w1/fit");
  });

  it("offers nothing to a delegate", () => {
    h.caps = {
      inSharedRecord: true,
      recordKind: "delegated",
      level: "manage",
      sections: null,
    };
    expect(render()).toBe("");
  });
});
