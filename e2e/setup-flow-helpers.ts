/**
 * v1.39 — driving the setup flow in a browser, shared by its journeys.
 *
 * Everything here addresses stable `data-slot` / `data-*` attributes, never
 * viewport text: the copy is i18n-driven and one of the specs runs every
 * locale. The API helpers ride the page's own cookie jar, so what they write
 * lands on the account the browser is signed in as.
 */
import { expect, type Page } from "@playwright/test";

export type SetupScreen =
  // The person flow (1.50).
  | "who"
  | "areas"
  | "units"
  | "profile"
  | "sources"
  | "reminders"
  | "ai"
  // The server setup, in the same frame.
  | "account-mfa"
  | "signups"
  | "relay"
  | "data"
  | "recovery";

export const SHELL = '[data-slot="onboarding-shell"]';

export async function expectScreen(page: Page, screen: SetupScreen) {
  await expect(page.locator(SHELL)).toHaveAttribute("data-screen", screen, {
    timeout: 15_000,
  });
}

/** Tick one or more chips of the question on screen. */
export async function choose(
  page: Page,
  question: string,
  values: readonly string[],
): Promise<void> {
  for (const value of values) {
    await page
      .locator(
        `[data-slot="onboarding-question-${question}"] [data-slot="onboarding-choice"][data-value="${value}"]`,
      )
      .click();
  }
}

export async function next(page: Page): Promise<void> {
  await page.locator('[data-slot="onboarding-next"]').click();
}

export async function skip(page: Page): Promise<void> {
  await page.locator('[data-slot="onboarding-skip"]').click();
}

/** The first screen: tick the disclaimer when it is still open. */
export async function acknowledge(page: Page): Promise<void> {
  await expectScreen(page, "who");
  const box = page.locator(
    '[data-slot="onboarding-disclaimer"] button[role="checkbox"]',
  );
  if ((await box.getAttribute("data-state")) !== "checked") {
    await box.click();
  }
}

/**
 * One call on the browser's own session, sent with the page's own fetch.
 *
 * Every Playwright API context in the runner shares one keep-alive agent,
 * and it can hand out a socket the server already closed on its idle
 * timeout; the call then dies with `read ECONNRESET` and CI counts the retry
 * as a failure. The page opens its own connection. A page that has not
 * navigated yet has no origin to fetch against, so it first opens the public
 * version endpoint: the specs call these helpers before their first real
 * navigation, and routing that case back through the API context is what
 * kept the flake alive.
 */
async function sessionCall(
  page: Page,
  method: "GET" | "POST" | "PATCH" | "PUT",
  path: string,
  body?: unknown,
): Promise<{ status: number; json: unknown }> {
  if (!page.url().startsWith("http")) {
    await page.goto("/api/version", { waitUntil: "domcontentloaded" });
  }
  return page.evaluate(
    async ({ method, path, body }) => {
      const res = await fetch(path, {
        method,
        headers:
          body === undefined
            ? undefined
            : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      return { status: res.status, json: await res.json().catch(() => null) };
    },
    { method, path, body },
  );
}

/**
 * Gives the account an app of its own for one service. Over plain HTTP a
 * fresh account has nothing to connect and the setup leaves the sources
 * screen out; a spec that looks at that screen calls this before "who".
 */
export async function offerASource(page: Page): Promise<void> {
  const res = await sessionCall(page, "PUT", "/api/strava/credentials", {
    clientId: "12345",
    clientSecret: "e2e-not-a-secret",
  });
  expect(res.status, "storing the service credentials").toBe(200);
}

/** The account payload, as the browser's session sees it. */
export async function readMe(page: Page): Promise<MePayload> {
  const res = await sessionCall(page, "GET", "/api/auth/me");
  expect(res.status, "reading the account payload").toBe(200);
  return (res.json as { data: MePayload }).data;
}

export interface MePayload {
  modules: Record<string, boolean>;
  onboarding: {
    steps: Array<{ id: string; status: string }>;
    needs: { recordTarget: string | null; areas: string[] };
    completedAt: string | null;
    firstResult: { task: string; completedAt: string | null } | null;
  };
  accountAccess?: {
    accounts: Array<{ accountId: string; recordKind: string }>;
  };
}

/** One answer through the answers route, on the browser's own session. */
export async function answer(page: Page, body: unknown): Promise<void> {
  const res = await sessionCall(page, "PATCH", "/api/onboarding/answers", body);
  expect(res.status, `answering ${JSON.stringify(body)}`).toBe(200);
}

/** `GET /api/setup` on the browser's own session. */
export async function readSetup(page: Page): Promise<SetupPayload> {
  const res = await sessionCall(page, "GET", "/api/setup");
  expect(res.status, "reading the setup state").toBe(200);
  return (res.json as { data: SetupPayload }).data;
}

export interface SetupPayload {
  person: {
    status: "pending" | "done";
    currentStep: string | null;
    segments: Array<{ id: string; screens: Array<{ id: string }> }>;
    planned: boolean;
    cardShown: boolean;
    cardDismissed: boolean;
    tasks: Array<{
      id: string;
      status: string;
      value: string | null;
      deadline: string | null;
    }>;
  };
  instance: {
    status: string;
    steps: Array<{ id: string; status: string }>;
    tasks: Array<{ id: string; status: string; value: string | null }>;
  } | null;
}

export async function complete(page: Page): Promise<void> {
  const res = await sessionCall(page, "POST", "/api/onboarding/complete", {});
  expect(res.status, "completing the flow").toBe(200);
}

/**
 * Walk "You" through the API so a later screen can be visited directly: who,
 * the areas and the basics, on the browser's own session.
 */
export async function answerYou(
  page: Page,
  recordTarget: "me" | "someone-else" | "both" = "me",
): Promise<void> {
  await answer(page, { step: "who", recordTarget });
  await answer(page, { step: "areas", areas: ["glucose", "weight-body"] });
  await answer(page, {
    step: "units",
    units: { unitPreference: "metric", glucoseUnit: "mg/dL" },
  });
}
