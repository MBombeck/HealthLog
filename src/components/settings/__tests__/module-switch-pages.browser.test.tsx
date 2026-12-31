/**
 * The pages that hold their module's own switch.
 *
 * Flipping it re-reads the account and redraws the page around it, and the
 * switch has to stay the same element all the way: one that is drawn anew, or
 * disabled while the write is on its way, drops the keyboard focus to the top
 * of the page.
 */
import type { ReactNode } from "react";
import { expect, it } from "vitest";
import { userEvent } from "vitest/browser";

import {
  AI_CAPABILITY_KEYS,
  type AiCapabilities,
  type AiCapabilityState,
} from "@/lib/ai/capabilities/types";
import type { ModuleKey } from "@/lib/modules/registry";
import type { AccountAccessEntry } from "@/lib/sharing/account-access-view";

import { stubFetch } from "../../../../tests/browser/fetch-stub";
import { authUser, renderWithApp } from "../../../../tests/browser/render";
import { AiSection } from "../ai-section";
import { EnvironmentSection } from "../environment-section";
import { GesundheitsakteSection } from "../gesundheitsakte-section";
import { McpSection } from "../mcp-section";

const PAGES: [ModuleKey, ReactNode][] = [
  ["environment", <EnvironmentSection key="environment" />],
  ["doctorReport", <GesundheitsakteSection key="doctorReport" />],
  ["mcp", <McpSection key="mcp" />],
  ["insights", <AiSection key="insights" />],
];

it.each(PAGES)("%s keeps the focus when switched on", async (key, page) => {
  const api = stubFetch();
  const write = api.deferred("PATCH", "/api/auth/me/modules");
  api.on("GET", "/api/auth/me", { data: authUser({ modules: {} }) });
  await renderWithApp(page, { user: { modules: { [key]: false } } });

  const find = () => document.getElementById(`module-toggle-${key}`)!;
  await expect.poll(find).toBeTruthy();
  await expect.poll(() => find().getAttribute("aria-checked")).toBe("false");
  const before = find();
  before.focus();
  await userEvent.keyboard(" ");

  await expect
    .poll(() => api.calls("PATCH", "/api/auth/me/modules").length)
    .toBe(1);
  expect(document.activeElement).toBe(before);
  // A second press while the write is on its way does not send another.
  await userEvent.keyboard(" ");
  write.release({ data: { modules: {}, updatedAt: "2026-01-01T00:00:00Z" } });

  await expect.poll(() => find().getAttribute("aria-checked")).toBe("true");
  expect(api.calls("PATCH", "/api/auth/me/modules")).toHaveLength(1);
  expect(find()).toBe(before);
  expect(document.activeElement).toBe(before);
});

/** What the server answers while the operator has every AI feature off. */
const OPERATOR_OFF: AiCapabilities = {
  capabilities: Object.fromEntries(
    AI_CAPABILITY_KEYS.map((key): [string, AiCapabilityState] => [
      key,
      { available: false, reason: "operator_disabled", onDeviceAllowed: false },
    ]),
  ) as AiCapabilities["capabilities"],
  provider: {
    configured: false,
    managedBy: null,
    canConfigure: false,
    responseTimeoutMs: 60_000,
  },
  consent: { status: "not_needed", since: null, recipients: [] },
};

it("shows the Coach as off, and locked, while the operator has it off", async () => {
  stubFetch();
  // The person's own switch is on; the server's answer for the module is not.
  await renderWithApp(<AiSection />, {
    user: {
      disableCoach: false,
      modules: { coach: false },
      ai: OPERATOR_OFF,
    },
  });
  const coach = () => document.getElementById("module-toggle-coach");
  await expect.poll(coach).toBeTruthy();
  await expect.poll(() => coach()!.getAttribute("aria-checked")).toBe("false");
  expect(coach()!.hasAttribute("disabled")).toBe(true);
});

const FORM = '[data-testid="share-create-submit"]';
const SCOPE = '[data-testid="report-scope-picker-share"]';
const PANEL = '[data-testid="health-record-export-panel"]';

it("offers a link with documents only while the doctor report is off", async () => {
  stubFetch().on("GET", "/api/share-links", { data: { shareLinks: [] } });
  const { screen } = await renderWithApp(<GesundheitsakteSection />, {
    user: { modules: { doctorReport: false } },
  });
  await expect.poll(() => document.querySelector(PANEL)).toBeNull();
  await expect.poll(() => document.querySelector(FORM)).toBeTruthy();
  expect(document.querySelector(SCOPE)).toBeNull();
  await screen.getByLabelText("Label").first().fill("Practice");
  // A name alone is not a link: there is nothing in it yet.
  expect(document.querySelector(FORM)!.hasAttribute("disabled")).toBe(true);
});

it.each([
  ["the guardian of a managed profile", "managed", true],
  ["a reader of somebody's record", "shared", false],
] as const)(
  "tells %s that the report is off",
  async (_who, recordKind, way) => {
    stubFetch();
    const active: AccountAccessEntry = {
      accountId: "other",
      username: "other",
      displayName: null,
      fullName: null,
      access: "write",
      level: "manage",
      recordKind,
      sections: null,
      canWrite: true,
      writableDomains: [],
      manageableDomains: [],
    };
    await renderWithApp(<GesundheitsakteSection />, {
      user: {
        modules: { doctorReport: false },
        accountAccess: { accounts: [active], active, canSwitch: true },
      },
    });
    const line = () =>
      document.querySelector('[data-slot="report-switched-off"]');
    await expect.poll(line).toBeTruthy();
    expect(line()!.textContent).toMatch(/^The doctor report is switched off\./);
    // The way to the switch only for whoever has it.
    expect(line()!.querySelector("a")?.getAttribute("href")).toBe(
      way ? "/settings/modules#module-doctorReport" : undefined,
    );
    expect(document.querySelector(PANEL)).toBeNull();
  },
);
