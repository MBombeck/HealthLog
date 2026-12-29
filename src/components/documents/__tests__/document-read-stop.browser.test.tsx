/**
 * #1403 — the person who starts a read in the open sheet can stop it there.
 * The sheet shows "Stop reading" as soon as the read is queued, offers no
 * second read while it runs, and ends without an error: the stop was theirs.
 */
import { beforeEach, expect, it } from "vitest";
import { page, userEvent } from "vitest/browser";
import { Toaster } from "sonner";

import type { AuthUser } from "@/hooks/use-auth";

import {
  stubFetch,
  type FetchStub,
} from "../../../../tests/browser/fetch-stub";
import { renderWithApp } from "../../../../tests/browser/render";
import { DocumentDetailSheet } from "../document-detail-sheet";

const DOCUMENT = {
  id: "doc-1",
  kind: "OTHER",
  title: "Letter",
  filename: "letter.docx",
  mimeType: "application/octet-stream",
  byteSize: 1000,
  status: "STORED",
  providerType: null,
  reportDate: null,
  documentDate: null,
  errorReason: null,
  factCount: 0,
  pendingCount: 0,
  conditionLinks: [],
  encounterLinks: [],
  vaccinationLinks: [],
  servingClass: "attachment",
  hasContentIndex: false,
  contentIndexSource: null,
  lastIndexAttemptAt: null,
  lastIndexOutcome: null,
  hasThumbnail: false,
  sourceSystem: null,
  sourceId: null,
  sourceUrl: null,
  createdAt: "2026-08-01T10:00:00.000Z",
  updatedAt: "2026-08-01T10:00:00.000Z",
  facts: [],
  summary: null,
  summaryGeneratedAt: null,
  summaryState: "NONE",
  extractionIncomplete: false,
  aiFailures: [],
};
const AVAILABLE = { available: true, reason: null, onDeviceAllowed: true };

type RunState = "none" | "running" | "stopped";
let state: RunState;
let api: FetchStub;

beforeEach(() => {
  state = "none";
  const run = () => ({
    id: "run-1",
    kind: "DOCUMENT_INDEX",
    documentId: "doc-1",
    status: state === "stopped" ? "FAILED" : "RUNNING",
    result: null,
    error:
      state === "stopped"
        ? { code: "aiRuns.stopped", message: "Stopped.", status: 409 }
        : null,
    createdAt: "2026-08-01T10:00:00.000Z",
    startedAt: null,
    finishedAt: null,
    queuedForMs: null,
    retryAfterMs: 200,
  });
  api = stubFetch()
    .on("GET", "/api/documents/inbound/doc-1", () => ({
      data: {
        ...DOCUMENT,
        aiRun: state === "running" ? { id: "run-1", phase: "running" } : null,
      },
    }))
    .on("GET", "/api/documents/inbound/capability", {
      data: { available: true, mode: "vision", reason: null, egress: "local" },
    })
    .on("GET", "/api/auth/me/documents-auto-ai-read", {
      data: { documentsAutoAiRead: false },
    })
    .on("GET", "/api/illness/episodes", { data: [] })
    .on("POST", "/api/documents/inbound/doc-1/index", () => {
      state = "running";
      return {
        status: 202,
        data: { runId: "run-1", status: "QUEUED", pollAfterMs: 200 },
      };
    })
    .on("GET", "/api/ai-runs/run-1", () => ({ data: run() }))
    .on("DELETE", "/api/ai-runs/run-1", () => {
      state = "stopped";
      return { data: { stopped: true } };
    });
});

const menu = () => page.getByRole("button", { name: "More options" });

it("offers the stop once the read is queued, and stops without an error", async () => {
  await renderWithApp(
    <>
      <DocumentDetailSheet
        documentId="doc-1"
        open
        onOpenChange={() => {}}
        assistAvailable
        contentIndexEnabled
      />
      <Toaster />
    </>,
    {
      user: {
        ai: {
          capabilities: { documentAi: AVAILABLE },
          provider: {
            configured: true,
            managedBy: "user",
            canConfigure: true,
            responseTimeoutMs: 60_000,
          },
        } as unknown as AuthUser["ai"],
      },
    },
  );

  await menu().click();
  await expect
    .element(page.getByRole("menuitem", { name: "Stop reading" }))
    .not.toBeInTheDocument();
  await page.getByRole("menuitem", { name: "Read with AI" }).click();

  // The document is asked again on its own; the sheet stayed open throughout.
  await expect
    .poll(() => api.calls("GET", "/api/documents/inbound/doc-1").length)
    .toBeGreaterThan(1);
  await menu().click();
  const stop = page.getByRole("menuitem", { name: "Stop reading" });
  await expect.element(stop).toBeVisible();
  // No second paid read beside the one that runs.
  for (const slot of ["document-detail-summary-generate", "assist-suggest"]) {
    expect(
      document
        .querySelector(`[data-slot="${slot}"]`)
        ?.getAttribute("aria-disabled"),
      slot,
    ).toBe("true");
  }
  await stop.click();

  await expect
    .poll(() => api.calls("DELETE", "/api/ai-runs/run-1").length)
    .toBe(1);
  // The run's own poll has met the stop, and the menu offers the read again.
  await userEvent.keyboard("{Escape}");
  await expect
    .poll(async () => {
      if (document.querySelector('[data-slot="document-read-ai"]') === null) {
        await menu().click();
      }
      return document
        .querySelector('[data-slot="document-read-ai"]')
        ?.getAttribute("aria-disabled");
    })
    .not.toBe("true");
  expect(document.querySelector("[data-sonner-toast]")).toBeNull();
  expect(document.querySelector('[role="alert"]')).toBeNull();
});
