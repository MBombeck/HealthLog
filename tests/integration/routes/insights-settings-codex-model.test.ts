/** The ChatGPT model is named only while the person's sign-in is connected. */
import { beforeEach, describe, expect, it } from "vitest";

import { GET } from "@/app/api/insights/settings/route";
import {
  codexCredentialKey,
  setCachedCodexSlug,
} from "@/lib/ai/codex-slug-cache";

import { callRoute } from "../../kit/call-route";
import { makeSession, makeUser } from "../../kit/factories";
import { getPrismaClient, truncateAllTables } from "../setup";

beforeEach(() => truncateAllTables(getPrismaClient()));

describe("GET /api/insights/settings codexModel", () => {
  it.each([
    ["connected", "gpt-test"],
    ["disconnected", null],
    ["expired", null],
  ])("%s: %s", async (codexConnectionStatus, codexModel) => {
    const user = await makeUser({ codexConnectionStatus });
    // The model that last answered on this sign-in.
    setCachedCodexSlug(
      { key: codexCredentialKey.user(user.id), accountId: "acct" },
      "gpt-test",
    );

    const res = await callRoute(GET, {
      method: "GET",
      route: "/api/insights/settings",
      auth: await makeSession(user),
    });

    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({ codexModel });
  });
});
