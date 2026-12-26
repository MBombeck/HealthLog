/**
 * What a guardian set up on a managed profile, after the profile changes
 * hands, over the real routes and a real Postgres.
 *
 *   1. A clinician share link a guardian made is dead on every surface once
 *      the person has claimed the profile, for a browser that had unlocked it
 *      too, and a link the person makes afterwards works.
 *   2. The same when that guardian is removed, steps away, or deletes or
 *      erases their account, without a handover. Another guardian's link
 *      stays.
 *   3. The channels and AI providers a guardian stored on the profile lie
 *      dormant while it is managed. After the claim they are gone, instead of
 *      starting to send the new owner's data. The device connections, which
 *      only bring readings in, stay.
 *   4. A copy of the record from before the claim, restored after it, brings
 *      none of that back, also when the person or an admin erased everything in
 *      between, or when the copy goes into another account.
 *   5. The repair in migration 0587, against rows as 1.50.2 wrote them, for a
 *      guardian removed earlier, one who stays, a claimed profile and an
 *      ordinary account.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

process.env.ENCRYPTION_KEY ??=
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
process.env.API_TOKEN_HMAC_KEY ??=
  "integration-share-link-hmac-key-at-least-32-chars";

import { topLevelStatements } from "../../scripts/migrate-deploy.mjs";
import { cookieJar, headerJar } from "./mock-next-headers";
import { getPrismaClient, switchSessionTo, truncateAllTables } from "./setup";
import { takePreWipeCopy } from "@/lib/account-deletion/pre-wipe-copy";
import { PRE_WIPE_BACKUP_TYPE_PREFIX } from "@/lib/account-deletion/pre-wipe-type";
import { uploadedBackupType } from "@/lib/export/backup-upload-type";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { storeBackupBlob } from "@/lib/export/store-backup-blob";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { destroyAllSessions } from "@/lib/auth/end-all-sessions";
import { hashToken } from "@/lib/auth/hmac";
import { resolveProviderChain } from "@/lib/ai/provider";
import { createManagedProfile } from "@/lib/managed-profiles/create";
import {
  claimManagedProfile,
  createHandover,
  readPendingHandoverDecision,
} from "@/lib/managed-profiles/handover";
import {
  FAKE_FOLDER_ID,
  makeServiceAccount,
} from "@/lib/documents/folders/__tests__/fake-drive";
import { DriveClient } from "@/lib/documents/folders/drive-client";
import { resolveShareToken } from "@/lib/clinician-share/resolve-share-token";
import { dispatchNotification } from "@/lib/notifications/dispatcher";
import {
  acceptGrant,
  inviteGrant,
  renounceGrantAndClearSwitch,
  revokeManagedProfileGuardian,
} from "@/lib/sharing/grants";

vi.mock("next/headers", async () => {
  const { cookieJar, headerJar } = await import("./mock-next-headers");
  return {
    headers: vi.fn(async () => ({
      get: (name: string) => headerJar.get(name.toLowerCase()) ?? null,
    })),
    cookies: vi.fn(async () => ({
      get: (name: string) => {
        const value = cookieJar.get(name);
        return value ? { name, value } : undefined;
      },
      set: (name: string, value: string) => {
        cookieJar.set(name, value);
      },
      delete: (name: string) => {
        cookieJar.delete(name);
      },
    })),
  };
});

vi.mock("next/navigation", async (original) => ({
  ...(await original<typeof import("next/navigation")>()),
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));

/** Where notifications would have gone. */
const egress = vi.hoisted(() => ({ urls: [] as string[] }));
vi.mock("@/lib/notifications/senders/webhook", () => ({
  sendViaWebhook: async (config: { url: string }) => {
    egress.urls.push(config.url);
    return { ok: true };
  },
}));

/** What happens elsewhere while the server waits for Telegram. */
const telegram = vi.hoisted(() => ({
  whileRegistering: null as (() => Promise<void>) | null,
}));
vi.mock("@/lib/telegram-webhook-state", async (original) => ({
  ...(await original<typeof import("@/lib/telegram-webhook-state")>()),
  registerTelegramWebhook: async () => {
    await telegram.whileRegistering?.();
    return { state: "active" };
  },
}));
vi.mock("@/lib/telegram", async (original) => ({
  ...(await original<typeof import("@/lib/telegram")>()),
  deleteTelegramWebhook: async () => undefined,
}));

const DAY = 86_400_000;
/** A weight nothing else in these records reads as. */
const NEW_WEIGHT = 77.7;

let counter = 0;

async function makeUser(label: string) {
  const suffix = `${label}-${counter++}`;
  return getPrismaClient().user.create({
    data: {
      username: `hsa-${suffix}`,
      email: `hsa-${suffix}@example.test`,
      displayName: suffix,
      timezone: "UTC",
      locale: "en",
      onboardingCompletedAt: new Date(),
    },
  });
}

async function signIn(userId: string, insideRecord: string | null = null) {
  headerJar.clear();
  cookieJar.clear();
  const session = await getPrismaClient().session.create({
    data: { userId, expiresAt: new Date(Date.now() + 600_000) },
  });
  cookieJar.set("healthlog_session", session.id);
  await switchSessionTo(session.id, insideRecord);
}

/** A visitor without a session. An unlock cookie in the jar stays. */
function leaveSession() {
  cookieJar.delete("healthlog_session");
  headerJar.clear();
}

/** A profile with two guardians. */
async function household() {
  const first = await makeUser("first");
  const second = await makeUser("second");
  const { profile } = await createManagedProfile({
    creatorId: first.id,
    displayName: "Robin",
    dateOfBirth: null,
    locale: "en",
    timezone: "UTC",
  });
  const invited = await inviteGrant({
    grantorId: profile.id,
    granteeId: second.id,
    access: "MANAGE",
    scope: null,
  });
  const secondGrant = await acceptGrant({
    grantId: invited.id,
    granteeId: second.id,
  });
  return { first, second, secondGrant, profile };
}

function jsonRequest(path: string, method: string, body?: unknown): Request {
  return new Request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

type Handler = (
  r: Request,
  c: { params: Promise<Record<string, string>> },
) => Promise<Response>;

async function call(
  handler: unknown,
  request: Request,
  params: Record<string, string> = {},
): Promise<Response> {
  return (handler as Handler)(request, { params: Promise.resolve(params) });
}

interface Share {
  id: string;
  token: string;
  passphrase: string;
}

/** Make a share link through the route, as whoever is signed in. */
async function makeShare(documentIds: string[] = []): Promise<Share> {
  const { POST } = await import("@/app/api/share-links/route");
  const res = await call(
    POST,
    jsonRequest("/api/share-links", "POST", {
      label: "Practice",
      rangeStart: new Date(Date.now() - 30 * DAY).toISOString(),
      rangeEnd: null,
      selection: { v: 2, leaves: ["WEIGHT"] },
      expiresAt: new Date(Date.now() + 89 * DAY).toISOString(),
      ...(documentIds.length > 0 ? { documentIds } : {}),
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()).data as Share;
}

async function unlock(share: Share): Promise<number> {
  const { POST } = await import("@/app/api/c/[token]/unlock/route");
  const res = await call(
    POST,
    jsonRequest(`/api/c/${share.token}/unlock`, "POST", {
      passphrase: share.passphrase,
    }),
    { token: share.token },
  );
  return res.status;
}

async function fhir(share: Share): Promise<Response> {
  const { GET } = await import("@/app/c/[token]/fhir/route");
  return call(GET, jsonRequest(`/c/${share.token}/fhir`, "GET"), {
    token: share.token,
  });
}

/** What every surface of a link answers: a status, or whether it rendered. */
async function surfaces(share: Share, documentId: string) {
  const { token } = share;
  const door = await import("@/app/c/[token]/route");
  const view = await import("@/app/c/[token]/view/page");
  const pdf = await import("@/app/c/[token]/report.pdf/route");
  const doc = await import("@/app/c/[token]/d/[id]/route");
  const status = async (handler: unknown, path: string, id?: string) =>
    (
      await call(handler, jsonRequest(path, "GET"), {
        token,
        ...(id ? { id } : {}),
      })
    ).status;
  return {
    unlock: await unlock(share),
    door: await status(door.GET, `/c/${token}`),
    view: await view
      .default({ params: Promise.resolve({ token }) })
      .then(() => "rendered")
      .catch((err: Error) => err.message),
    fhir: (await fhir(share)).status,
    pdf: await status(pdf.GET, `/c/${token}/report.pdf`),
    document: await status(doc.GET, `/c/${token}/d/${documentId}`, documentId),
  };
}

const DEAD = {
  unlock: 401,
  door: 404,
  view: "NOT_FOUND",
  fhir: 404,
  pdf: 404,
  document: 404,
};

async function uploadDocument(): Promise<string> {
  const { POST } = await import("@/app/api/documents/inbound/route");
  const form = new FormData();
  form.append(
    "file",
    new Blob(["%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n"]),
    "letter.pdf",
  );
  const res = await call(
    POST,
    new Request("http://localhost/api/documents/inbound", {
      method: "POST",
      body: form,
    }),
  );
  expect(res.status, await res.clone().text()).toBe(201);
  return (await res.json()).data.id as string;
}

async function recordWeight(userId: string, value: number, hoursAgo = 1) {
  await getPrismaClient().measurement.create({
    data: {
      userId,
      type: "WEIGHT",
      value,
      unit: "kg",
      measuredAt: new Date(Date.now() - hoursAgo * 3_600_000),
      source: "MANUAL",
    },
  });
}

/** Hand the profile over and let its person claim it. */
async function handOver(profileId: string, guardianId: string) {
  const { token } = await createHandover({
    profileId,
    guardianId,
    expiresInDays: 7,
    proposals: [],
  });
  const suffix = counter++;
  await claimManagedProfile({
    link: { rawToken: token },
    username: `robin${suffix}`,
    email: `robin-${suffix}@example.test`,
    passwordHash: "not-a-real-hash",
  });
}

/** "Delete all my data", through the route, as the account itself. */
async function eraseOwnData(userId: string) {
  await signIn(userId);
  const { DELETE } = await import("@/app/api/settings/data/route");
  const res = await call(
    DELETE,
    jsonRequest("/api/settings/data", "DELETE", { confirm: "DELETE" }),
  );
  expect(res.status, await res.clone().text()).toBe(200);
  leaveSession();
}

/** Change the append-only audit log the way only its owner can. */
async function onAuditLog(change: () => Promise<unknown>) {
  const prisma = getPrismaClient();
  await prisma.$executeRawUnsafe(
    `ALTER TABLE "audit_logs" DISABLE TRIGGER USER`,
  );
  try {
    await change();
  } finally {
    await prisma.$executeRawUnsafe(
      `ALTER TABLE "audit_logs" ENABLE TRIGGER USER`,
    );
  }
}

async function auditCount(userId: string, action: string) {
  return getPrismaClient().auditLog.count({ where: { userId, action } });
}

beforeEach(async () => {
  await truncateAllTables(getPrismaClient());
  cookieJar.clear();
  headerJar.clear();
  egress.urls.length = 0;
});

describe("a guardian's share link after the handover", () => {
  it("is dead on every surface, and the new owner's own link works", async () => {
    const { first, profile } = await household();
    await getPrismaClient().user.update({
      where: { id: profile.id },
      data: { modulePreferencesJson: { inboundDocuments: true } },
    });
    await signIn(first.id, profile.id);
    const documentId = await uploadDocument();
    const share = await makeShare([documentId]);

    // It works while the profile is managed: the browser unlocks and reads.
    leaveSession();
    await recordWeight(profile.id, 60.1, 2);
    expect(await surfaces(share, documentId)).toEqual({
      unlock: 200,
      door: 307,
      view: "rendered",
      fhir: 200,
      pdf: 200,
      document: 200,
    });

    await handOver(profile.id, first.id);
    await recordWeight(profile.id, NEW_WEIGHT);

    // The unlock cookie from before the handover is still in the jar.
    const read = await fhir(share);
    expect(await read.text()).not.toContain(String(NEW_WEIGHT));
    expect(await surfaces(share, documentId)).toEqual(DEAD);
    expect(await auditCount(profile.id, "share-link.revoke.handover")).toBe(1);

    await signIn(profile.id);
    const own = await makeShare([documentId]);
    leaveSession();
    expect(await surfaces(own, documentId)).toMatchObject({
      unlock: 200,
      view: "rendered",
      fhir: 200,
      document: 200,
    });
    expect(await (await fhir(own)).text()).toContain(String(NEW_WEIGHT));
  });

  it("stays refused even when the row was never revoked", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    const share = await makeShare();
    leaveSession();
    expect(await unlock(share)).toBe(200);
    await handOver(profile.id, first.id);
    // A link whose write landed a moment after the claim swept the profile.
    await getPrismaClient().clinicianShareLink.updateMany({
      where: { userId: profile.id },
      data: { revokedAt: null },
    });
    expect((await fhir(share)).status).toBe(404);
    expect(await unlock(share)).toBe(401);
  });
});

describe("a guardian's share link after they leave the profile", () => {
  const departures = {
    "another guardian removes them": async (
      h: Awaited<ReturnType<typeof household>>,
    ) => {
      await revokeManagedProfileGuardian({
        profileId: h.profile.id,
        guardianId: h.first.id,
        grantId: h.secondGrant.id,
      });
    },
    "they step away": async (h: Awaited<ReturnType<typeof household>>) => {
      await renounceGrantAndClearSwitch({
        grantId: h.secondGrant.id,
        granteeId: h.second.id,
      });
    },
    "they delete their account": async (
      h: Awaited<ReturnType<typeof household>>,
    ) => {
      await signIn(h.second.id);
      const { DELETE } = await import("@/app/api/settings/account/route");
      const res = await call(
        DELETE,
        jsonRequest("/api/settings/account", "DELETE", {
          confirm: "DELETE_ACCOUNT",
        }),
      );
      expect(res.status, await res.clone().text()).toBe(200);
    },
    "they erase their data": async (
      h: Awaited<ReturnType<typeof household>>,
    ) => {
      await eraseOwnData(h.second.id);
    },
  };

  it.each(Object.entries(departures))("ends when %s", async (_name, leave) => {
    const h = await household();
    await signIn(h.first.id, h.profile.id);
    const remaining = await makeShare();
    await signIn(h.second.id, h.profile.id);
    const leaving = await makeShare();
    leaveSession();
    expect(await unlock(leaving)).toBe(200);
    expect((await fhir(leaving)).status).toBe(200);

    await leave(h);
    leaveSession();

    expect((await fhir(leaving)).status).toBe(404);
    expect(await unlock(leaving)).toBe(401);
    // The guardian who stays keeps the link they made.
    expect(await unlock(remaining)).toBe(200);
    expect((await fhir(remaining)).status).toBe(200);
  });

  it("ends when they reset their credentials", async () => {
    const h = await household();
    await signIn(h.second.id, h.profile.id);
    const share = await makeShare();
    await signIn(h.first.id, h.profile.id);
    const remaining = await makeShare();
    leaveSession();
    await destroyAllSessions(h.second.id);
    expect(await unlock(share)).toBe(401);
    expect(await unlock(remaining)).toBe(200);
  });

  it("is listed as not active when only the access behind it is gone", async () => {
    const h = await household();
    await signIn(h.second.id, h.profile.id);
    const leaving = await makeShare();
    await signIn(h.first.id, h.profile.id);
    const remaining = await makeShare();
    // The grant ran out: nothing revoked the row.
    await getPrismaClient().accountGrant.update({
      where: { id: h.secondGrant.id },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const { GET } = await import("@/app/api/share-links/route");
    const res = await call(GET, jsonRequest("/api/share-links", "GET"));
    const { shareLinks } = (await res.json()).data as {
      shareLinks: { id: string; active: boolean; revokedAt: string | null }[];
    };
    const byId = Object.fromEntries(shareLinks.map((l) => [l.id, l]));
    expect(byId[leaving.id]).toMatchObject({ active: false, revokedAt: null });
    expect(byId[remaining.id]).toMatchObject({ active: true });
  });
});

/** A link as an earlier release stored it: no creator. */
async function legacyLink(
  userId: string,
  createdAt: Date,
  over: { revokedAt?: Date } = {},
) {
  const token = `hls_${(counter++).toString(16).padStart(48, "0")}`;
  const { id } = await getPrismaClient().clinicianShareLink.create({
    data: {
      userId,
      tokenHash: hashToken(token),
      label: "Earlier",
      rangeStart: new Date(Date.now() - 30 * DAY),
      sectionsJson: { v: 2, leaves: ["WEIGHT"] },
      expiresAt: new Date(Date.now() + 30 * DAY),
      revokedAt: over.revokedAt ?? null,
      createdAt,
    },
    select: { id: true },
  });
  return { id, token };
}

describe("what a guardian stored on the profile that sends or feeds data", () => {
  const HOOK = "https://hooks.example.org/guardian";

  async function notify(userId: string) {
    await dispatchNotification({
      userId,
      eventType: "MEDICATION_REMINDER",
      title: "Reminder",
      message: "Time for the evening dose",
    });
  }

  /** Everything here goes through a route a guardian reaches in the profile. */
  async function put(path: string, body: unknown): Promise<number> {
    const modules: Record<string, () => Promise<{ PUT?: unknown }>> = {
      webhook: () => import("@/app/api/settings/webhook/route"),
      telegram: () => import("@/app/api/settings/telegram/route"),
      "report-schedule": () =>
        import("@/app/api/settings/report-schedule/route"),
    };
    const { PUT } = await modules[path]!();
    const res = await call(
      PUT,
      jsonRequest(`/api/settings/${path}`, "PUT", body),
    );
    return res.status;
  }

  it("a notification channel is dormant while managed and gone after the claim", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    expect(await put("webhook", { url: HOOK, enabled: true })).toBe(200);

    // The profile is never notified itself; its reminders go to its guardians.
    await notify(profile.id);
    expect(egress.urls).toEqual([]);

    await handOver(profile.id, first.id);
    await notify(profile.id);
    expect(egress.urls).toEqual([]);
  });

  it("an AI provider is dormant while managed and gone after the claim", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    const { PATCH } = await import("@/app/api/user/ai-provider/route");
    const res = await call(
      PATCH,
      jsonRequest("/api/user/ai-provider", "PATCH", {
        provider: "LOCAL",
        baseUrl: "https://llm.example.org/v1",
        model: "guardian-model",
        localKey: "guardian-key",
      }),
    );
    expect(res.status, await res.clone().text()).toBe(200);
    const chain = async () =>
      (await resolveProviderChain(profile.id, "briefing")).map(
        (entry) => entry.providerType,
      );

    // The profile's AI runs on the source its guardian picked, not on this.
    leaveSession();
    expect(await chain()).toEqual([]);

    await handOver(profile.id, first.id);
    expect(await chain()).toEqual([]);
  });

  it("the rest is gone, the device connections stay, and the record says what ended", async () => {
    const prisma = getPrismaClient();
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    expect(
      await put("telegram", {
        botToken: "123456:guardian-bot",
        chatId: "4242",
        enabled: false,
      }),
    ).toBe(200);
    expect(await put("webhook", { url: HOOK, enabled: true })).toBe(200);
    expect(
      await put("report-schedule", { cadence: "MONTHLY", window: "PERIOD" }),
    ).toBe(200);
    // Connections the profile's integrations page stores: they only bring
    // readings in, and the new owner's syncs go on.
    await prisma.user.update({
      where: { id: profile.id },
      data: { nightscoutUrlEncrypted: "sealed", ouraUserId: "ring" },
    });
    await prisma.withingsConnection.create({
      data: {
        userId: profile.id,
        withingsUserId: "scale",
        accessToken: "sealed",
        refreshToken: "sealed",
        tokenExpiresAt: new Date(Date.now() + DAY),
      },
    });
    // The guardian's own cloud folder, with their credentials.
    await prisma.healthConnectRemoteSource.create({
      data: {
        userId: profile.id,
        folderUrl: "https://cloud.example.org/export",
        credentialsEncrypted: "sealed",
      },
    });
    // A connect the guardian started and has not finished.
    await prisma.whoopConnectTicket.create({
      data: {
        userId: profile.id,
        tokenHash: "started",
        expiresAt: new Date(Date.now() + DAY),
      },
    });
    // A channel of another account is nobody's business here.
    await prisma.notificationChannel.create({
      data: { userId: first.id, type: "NTFY", config: "sealed" },
    });

    await handOver(profile.id, first.id);

    expect(
      await prisma.user.findUniqueOrThrow({
        where: { id: profile.id },
        select: {
          telegramBotToken: true,
          telegramChatId: true,
          reportScheduleJson: true,
          nightscoutUrlEncrypted: true,
          ouraUserId: true,
        },
      }),
    ).toEqual({
      telegramBotToken: null,
      telegramChatId: null,
      reportScheduleJson: null,
      nightscoutUrlEncrypted: "sealed",
      ouraUserId: "ring",
    });
    expect(
      await prisma.notificationChannel.findMany({ select: { userId: true } }),
    ).toEqual([{ userId: first.id }]);
    expect(await prisma.withingsConnection.count()).toBe(1);
    expect(await prisma.healthConnectRemoteSource.count()).toBe(0);
    expect(await prisma.whoopConnectTicket.count()).toBe(0);

    // By name, never by value.
    const [entry] = await prisma.auditLog.findMany({
      where: {
        userId: profile.id,
        action: "managed_profile.handover.connections_ended",
      },
    });
    expect(entry?.details).toContain("NotificationChannel");
    expect(entry?.details).toContain("telegramChatId");
    expect(entry?.details).not.toContain("example.org");
    expect(entry?.details).not.toContain("4242");
  });

  it("a channel saved while the profile changes hands is not written", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    vi.stubEnv("NEXT_PUBLIC_APP_URL", "https://health.example.org");
    vi.stubEnv("APP_URL", "https://health.example.org");
    // The claim lands while the server waits for Telegram's answer.
    telegram.whileRegistering = () => handOver(profile.id, first.id);
    try {
      expect(
        await put("telegram", {
          botToken: "123456:guardian-bot",
          chatId: "4242",
          enabled: true,
        }),
      ).toBe(403);
    } finally {
      telegram.whileRegistering = null;
      vi.unstubAllEnvs();
    }
    expect(
      await getPrismaClient().user.findUniqueOrThrow({
        where: { id: profile.id },
        select: { telegramBotToken: true, telegramChatId: true },
      }),
    ).toEqual({ telegramBotToken: null, telegramChatId: null });
    expect(await getPrismaClient().notificationChannel.count()).toBe(0);
  });

  it("a Drive folder saved while the profile changes hands is not written", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    const { PUT } = await import("@/app/api/documents/folders/[kind]/route");
    // The claim lands while the server waits for Google's answer.
    const check = vi
      .spyOn(DriveClient.prototype, "checkFolder")
      .mockImplementation(async () => {
        await handOver(profile.id, first.id);
        return { name: "Letters" };
      });
    try {
      const res = await call(
        PUT,
        jsonRequest("/api/documents/folders/drive", "PUT", {
          folder: FAKE_FOLDER_ID,
          serviceAccountKey: makeServiceAccount().json,
          enabled: true,
        }),
        { kind: "drive" },
      );
      expect(res.status).toBe(403);
    } finally {
      check.mockRestore();
    }
    expect(await getPrismaClient().documentFolderSource.count()).toBe(0);
  });

  it("does not follow the guardian's browser into the claimed record", async () => {
    const { first, profile } = await household();
    await signIn(first.id, profile.id);
    const session = cookieJar.get("healthlog_session")!;
    await handOver(profile.id, first.id);
    expect(
      await getPrismaClient().session.findUniqueOrThrow({
        where: { id: session },
        select: { userId: true, actingAsUserId: true },
      }),
    ).toEqual({ userId: first.id, actingAsUserId: null });
  });
});

describe("a copy of the record restored after the claim", () => {
  async function setAiAndReport(baseUrl: string) {
    const ai = await import("@/app/api/user/ai-provider/route");
    const report = await import("@/app/api/settings/report-schedule/route");
    const answers = [
      await call(
        ai.PATCH,
        jsonRequest("/api/user/ai-provider", "PATCH", {
          provider: "LOCAL",
          baseUrl,
          model: "some-model",
        }),
      ),
      await call(
        report.PUT,
        jsonRequest("/api/settings/report-schedule", "PUT", {
          cadence: "MONTHLY",
          window: "PERIOD",
        }),
      ),
    ];
    expect(answers.map((r) => r.status)).toEqual([200, 200]);
  }

  /** Answers the names of the settings the restore left out. */
  async function restore(backupId: string): Promise<string[]> {
    const backup = await getPrismaClient().dataBackup.findUniqueOrThrow({
      where: { id: backupId },
      select: STORED_BACKUP_SELECT,
    });
    const outcome = await restoreBackup({
      backup,
      actorUserId: (await makeUser("admin")).id,
      ipAddress: null,
      restoreInstanceSettings: false,
    });
    if (!outcome.ok) throw new Error(outcome.message);
    return outcome.response.skipped.catalogueKeys.map((entry) => entry.key);
  }

  const settings = (id: string) =>
    getPrismaClient().user.findUniqueOrThrow({
      where: { id },
      select: {
        aiProvider: true,
        aiLocalBaseUrl: true,
        reportScheduleJson: true,
        documentsAutoAiRead: true,
      },
    });

  const givenPersonally = (id: string) =>
    getPrismaClient().user.findUniqueOrThrow({
      where: { id },
      select: {
        disclaimerAcknowledgedAt: true,
        disclaimerAcknowledgedVersion: true,
        onboardingCompletedAt: true,
      },
    });

  const activeConsents = (userId: string) =>
    getPrismaClient().consentReceipt.count({
      where: { userId, revokedAt: null },
    });

  /** A managed profile with everything a copy can carry of its guardian. */
  async function setUpByGuardian() {
    const prisma = getPrismaClient();
    const h = await household();
    await signIn(h.first.id, h.profile.id);
    await setAiAndReport("https://llm.example.org/v1");
    leaveSession();
    await prisma.user.update({
      where: { id: h.profile.id },
      data: {
        documentsAutoAiRead: true,
        disclaimerAcknowledgedAt: new Date(),
        disclaimerAcknowledgedVersion: "guardian",
        onboardingCompletedAt: new Date(),
      },
    });
    await prisma.consentReceipt.create({
      data: {
        userId: h.profile.id,
        kind: "ai_full",
        artefact: "{}",
        signedAt: new Date(),
      },
    });
    await recordWeight(h.profile.id, NEW_WEIGHT);
    return h;
  }

  async function expectNothingOfTheGuardian(userId: string) {
    expect(await settings(userId)).toEqual({
      aiProvider: null,
      aiLocalBaseUrl: null,
      reportScheduleJson: null,
      documentsAutoAiRead: false,
    });
    expect(await resolveProviderChain(userId, "briefing")).toEqual([]);
    expect(await activeConsents(userId)).toBe(0);
  }

  /** Store a payload as a copy that a wipe of the account leaves in place. */
  async function storeCopy(
    userId: string,
    type: string,
    payload: Record<string, unknown>,
  ) {
    return storeBackupBlob(
      getPrismaClient(),
      { userId, type, preview: () => null },
      async (write) => write(JSON.stringify(payload)),
    );
  }

  /** The copy an earlier release wrote: nothing in it says "managed". */
  async function earlierCopy(userId: string) {
    const { payload } = await buildFullBackupPayload(
      getPrismaClient(),
      userId,
      { purpose: "disaster-recovery" },
    );
    return storeCopy(userId, `${PRE_WIPE_BACKUP_TYPE_PREFIX}1`, {
      ...payload,
      managedProfile: undefined,
    });
  }

  /** The claim's two records, moved to `at` or removed. */
  async function rewriteClaim(at: Date | null) {
    const prisma = getPrismaClient();
    if (at === null) await prisma.managedProfileHandover.deleteMany({});
    else {
      await prisma.managedProfileHandover.updateMany({ data: { usedAt: at } });
    }
    await onAuditLog(() =>
      at === null
        ? prisma.auditLog.deleteMany({})
        : prisma.auditLog.updateMany({ data: { createdAt: at } }),
    );
  }

  it.each([
    ["the handover row is there", false],
    ["an earlier release let the guardian's erasure take the row along", true],
  ])(
    "an earlier copy brings nothing of the guardian back when %s",
    async (_name, erased) => {
      const prisma = getPrismaClient();
      const { first, second, profile } = await setUpByGuardian();
      await signIn(first.id, profile.id);
      const share = await makeShare();
      leaveSession();
      const before = await earlierCopy(profile.id);

      await handOver(profile.id, second.id);
      if (erased) await prisma.managedProfileHandover.deleteMany({});
      await prisma.measurement.deleteMany({ where: { userId: profile.id } });

      const leftOut = await restore(before.id);

      expect(await prisma.measurement.count()).toBe(1);
      await expectNothingOfTheGuardian(profile.id);
      expect(leftOut).toEqual(
        expect.arrayContaining(["aiLocalBaseUrl", "reportScheduleJson"]),
      );
      expect(await unlock(share)).toBe(401);
      expect(await prisma.notificationChannel.count()).toBe(0);
    },
  );

  it.each([
    ["nothing else happened", async () => undefined],
    ["the person erased all their data", eraseOwnData],
    // What the admin's "Delete all data" leaves of the claim: nothing.
    ["an admin erased all data", async () => rewriteClaim(null)],
    // Or a copy that took longer to read than the claim was away.
    [
      "the copy is stamped later than the claim",
      async () => rewriteClaim(new Date(Date.now() - 2 * DAY)),
    ],
  ])(
    "a copy of a managed profile brings nothing back when %s",
    async (_name, meanwhile: (userId: string) => Promise<unknown>) => {
      const prisma = getPrismaClient();
      const { first, profile } = await setUpByGuardian();
      const before = await takePreWipeCopy(prisma, profile.id);
      await handOver(profile.id, first.id);
      await meanwhile(profile.id);

      await restore(before.id);

      expect(await prisma.measurement.count()).toBe(1);
      await expectNothingOfTheGuardian(profile.id);
      // The person gives both themselves, as the claim asked of them.
      expect(await givenPersonally(profile.id)).toEqual({
        disclaimerAcknowledgedAt: null,
        disclaimerAcknowledgedVersion: null,
        onboardingCompletedAt: null,
      });
    },
  );

  it("an earlier copy brings nothing back after the person erased all their data", async () => {
    const prisma = getPrismaClient();
    const { first, second, profile } = await setUpByGuardian();
    const before = await earlierCopy(profile.id);
    await handOver(profile.id, first.id);
    await eraseOwnData(profile.id);

    // What stays of the handover says when, and nothing about anybody.
    const kept = await prisma.managedProfileHandover.findMany();
    expect(kept).toMatchObject([
      { profileId: profile.id, createdById: null, proposalsJson: {} },
    ]);
    expect(kept[0]!.usedAt).not.toBeNull();
    expect(JSON.stringify(kept)).not.toContain(first.id);
    expect(JSON.stringify(kept)).not.toContain(second.id);
    expect(await readPendingHandoverDecision(profile.id)).toBeNull();

    await restore(before.id);

    expect(await prisma.measurement.count()).toBe(1);
    await expectNothingOfTheGuardian(profile.id);
  });

  it("a guardian who erases their data leaves the claim on the record, without themselves", async () => {
    const prisma = getPrismaClient();
    const { first, second, profile } = await household();
    await handOver(profile.id, second.id);
    // A link nobody used goes with whoever made it.
    const { profile: other } = await createManagedProfile({
      creatorId: first.id,
      displayName: "Kim",
      dateOfBirth: null,
      locale: "en",
      timezone: "UTC",
    });
    const invited = await inviteGrant({
      grantorId: other.id,
      granteeId: second.id,
      access: "MANAGE",
      scope: null,
    });
    await acceptGrant({ grantId: invited.id, granteeId: second.id });
    await createHandover({
      profileId: other.id,
      guardianId: second.id,
      expiresInDays: 7,
      proposals: [],
    });

    await eraseOwnData(second.id);

    const kept = await prisma.managedProfileHandover.findMany();
    expect(kept).toMatchObject([{ profileId: profile.id, createdById: null }]);
    expect(JSON.stringify(kept)).not.toContain(second.id);
    // The new owner's decision about the other guardian is still theirs.
    const pending = await readPendingHandoverDecision(profile.id);
    expect(pending?.guardians.map((g) => g.displayName)).toEqual([
      first.displayName,
    ]);
  });

  it("does not put a guardian's document folder back, and keeps the person's own", async () => {
    const prisma = getPrismaClient();
    const { first, profile } = await setUpByGuardian();
    const folder = (folderRef: string) =>
      prisma.documentFolderSource.create({
        data: { userId: profile.id, kind: "SERVER_FOLDER", folderRef },
      });
    await folder("guardian");
    const before = await takePreWipeCopy(prisma, profile.id);
    await handOver(profile.id, first.id);
    expect(await prisma.documentFolderSource.count()).toBe(0);
    await folder("own");

    expect(await restore(before.id)).toContain("documentFolderSources");

    expect(
      await prisma.documentFolderSource.findMany({
        select: { folderRef: true },
      }),
    ).toEqual([{ folderRef: "own" }]);
  });

  it("brings nothing of the guardian into another account", async () => {
    const prisma = getPrismaClient();
    const { profile } = await setUpByGuardian();
    const { payload } = await buildFullBackupPayload(prisma, profile.id, {
      purpose: "disaster-recovery",
    });
    await prisma.user.delete({ where: { id: profile.id } });
    const target = await makeUser("target");
    const before = await givenPersonally(target.id);
    const copy = await storeCopy(target.id, uploadedBackupType(true, 1), {
      ...payload,
      userId: target.id,
    });

    await restore(copy.id);

    expect(
      await prisma.measurement.count({ where: { userId: target.id } }),
    ).toBe(1);
    await expectNothingOfTheGuardian(target.id);
    expect(await givenPersonally(target.id)).toEqual(before);
  });

  it("brings everything back while the profile is still managed", async () => {
    const prisma = getPrismaClient();
    const { profile } = await setUpByGuardian();
    const before = await takePreWipeCopy(prisma, profile.id);
    await prisma.user.update({
      where: { id: profile.id },
      data: { aiProvider: null, aiLocalBaseUrl: null },
    });

    expect(await restore(before.id)).toEqual([]);

    expect(await settings(profile.id)).toMatchObject({
      aiProvider: "LOCAL",
      aiLocalBaseUrl: "https://llm.example.org/v1",
      documentsAutoAiRead: true,
    });
    expect(await activeConsents(profile.id)).toBe(1);
  });

  it("brings back what the new owner set up themselves", async () => {
    const prisma = getPrismaClient();
    const { first, profile } = await household();
    await handOver(profile.id, first.id);
    await signIn(profile.id);
    await setAiAndReport("https://own-llm.example.org/v1");
    leaveSession();
    // Written within a minute of the claim, and theirs all the same.
    const own = await takePreWipeCopy(prisma, profile.id);
    await prisma.user.update({
      where: { id: profile.id },
      data: { aiProvider: null, aiLocalBaseUrl: null },
    });

    expect(await restore(own.id)).toEqual([]);

    expect(await settings(profile.id)).toMatchObject({
      aiProvider: "LOCAL",
      aiLocalBaseUrl: "https://own-llm.example.org/v1",
      reportScheduleJson: expect.objectContaining({ cadence: "MONTHLY" }),
    });
  });
});

describe("the repair in migration 0587", () => {
  const statements = topLevelStatements(
    readFileSync(
      join(
        process.cwd(),
        "prisma/migrations/0587_share_link_creator/migration.sql",
      ),
      "utf8",
    ),
    // The schema part is applied already; its body is blanked by the reader.
  ).filter((statement) => statement.startsWith("UPDATE"));

  async function migrate() {
    for (const statement of statements) {
      await getPrismaClient().$executeRawUnsafe(statement);
    }
  }

  /**
   * Undo what 1.50.2 did not write: the creator. The audit row beside each
   * link is the one the route wrote, unchanged since then.
   */
  async function asWrittenBefore() {
    await getPrismaClient().clinicianShareLink.updateMany({
      data: { createdById: null },
    });
  }

  /** The removal as 1.50.2 did it: the grant ends and nothing else. */
  async function removedBefore(grantId: string) {
    await getPrismaClient().accountGrant.update({
      where: { id: grantId },
      data: { revokedAt: new Date(), revokedBy: "GRANTOR" },
    });
  }

  const row = (id: string) =>
    getPrismaClient().clinicianShareLink.findUniqueOrThrow({ where: { id } });

  it("has its three repairs", () => {
    expect(statements).toHaveLength(3);
  });

  it("a guardian removed before the update: their link is closed, and the one who stays keeps theirs", async () => {
    const h = await household();
    await signIn(h.second.id, h.profile.id);
    const removed = await makeShare();
    await signIn(h.first.id, h.profile.id);
    const stays = await makeShare();
    leaveSession();
    await asWrittenBefore();
    await removedBefore(h.secondGrant.id);

    await migrate();

    const closed = await row(removed.id);
    expect(closed.createdById).toBe(h.second.id);
    // Revoked in the row, so an older image refuses it as well.
    expect(closed.revokedAt).not.toBeNull();
    expect(await unlock(removed)).toBe(401);
    expect((await fhir(removed)).status).toBe(404);
    expect(await row(stays.id)).toMatchObject({
      createdById: h.first.id,
      revokedAt: null,
    });
    expect(await unlock(stays)).toBe(200);
    expect((await fhir(stays)).status).toBe(200);
  });

  it("no audit row on a managed profile: the link ends", async () => {
    const h = await household();
    await signIn(h.second.id, h.profile.id);
    const removed = await makeShare();
    leaveSession();
    await asWrittenBefore();
    await removedBefore(h.secondGrant.id);
    await onAuditLog(() =>
      getPrismaClient().auditLog.deleteMany({
        where: { action: "share-link.create" },
      }),
    );
    // Refused by the app even before the repair ran.
    expect(await unlock(removed)).toBe(401);

    await migrate();
    const closed = await row(removed.id);
    expect(closed.createdById).toBeNull();
    // Stored in UTC, like every timestamp the app writes.
    expect(Math.abs(closed.revokedAt!.getTime() - Date.now())).toBeLessThan(
      60_000,
    );

    await migrate();
    expect((await row(removed.id)).revokedAt).toEqual(closed.revokedAt);
  });

  it.each([
    [
      "deleted their account",
      (id: string) => getPrismaClient().user.delete({ where: { id } }),
    ],
    [
      "asked for it to be deleted",
      (id: string) =>
        getPrismaClient().user.update({
          where: { id },
          data: { deletionRequestedAt: new Date() },
        }),
    ],
  ])("a guardian who %s: their link is closed", async (_name, leave) => {
    const h = await household();
    await signIn(h.second.id, h.profile.id);
    const theirs = await makeShare();
    leaveSession();
    await asWrittenBefore();
    await leave(h.second.id);

    await migrate();

    expect(await row(theirs.id)).toMatchObject({
      createdById: h.second.id,
      revokedAt: expect.any(Date),
    });
  });

  it("a claimed profile whose handover row is gone: the audit log still dates the claim", async () => {
    const prisma = getPrismaClient();
    const h = await household();
    const guardians = await legacyLink(
      h.profile.id,
      new Date(Date.now() - DAY),
    );
    await handOver(h.profile.id, h.first.id);
    await prisma.managedProfileHandover.deleteMany({});
    // The claim closed it; an earlier release left it open.
    await prisma.clinicianShareLink.updateMany({ data: { revokedAt: null } });
    const owners = await legacyLink(h.profile.id, new Date(Date.now() + 1000));

    await migrate();

    expect((await row(guardians.id)).revokedAt).not.toBeNull();
    expect((await row(owners.id)).revokedAt).toBeNull();
  });

  it("a link somebody else made on an account nobody manages is closed", async () => {
    const h = await household();
    await signIn(h.first.id, h.profile.id);
    const theirs = await makeShare();
    leaveSession();
    await asWrittenBefore();
    // Nothing is left that dates the claim.
    await getPrismaClient().user.update({
      where: { id: h.profile.id },
      data: { managedProfileAt: null },
    });

    await migrate();

    expect((await row(theirs.id)).revokedAt).not.toBeNull();
  });

  it("an ordinary account keeps its links, with an audit row or without", async () => {
    const adult = await makeUser("adult");
    await signIn(adult.id);
    const known = await makeShare();
    leaveSession();
    await asWrittenBefore();
    const unknown = await legacyLink(adult.id, new Date());

    await migrate();

    expect(await row(known.id)).toMatchObject({
      createdById: adult.id,
      revokedAt: null,
    });
    expect(await unlock(known)).toBe(200);
    expect(await row(unknown.id)).toMatchObject({
      createdById: null,
      revokedAt: null,
    });
    expect(await resolveShareToken(unknown.token)).toMatchObject({
      ownerUserId: adult.id,
    });
  });

  it("a claimed profile: links from before the claim end, later ones stay", async () => {
    const prisma = getPrismaClient();
    const claimedAt = new Date(Date.now() - 10 * DAY);
    const before = new Date(claimedAt.getTime() - DAY);
    const claimed = await makeUser("claimed");
    await prisma.managedProfileHandover.create({
      data: {
        profileId: claimed.id,
        tokenHash: "claimed",
        proposalsJson: {},
        expiresAt: new Date(Date.now() + DAY),
        usedAt: claimedAt,
      },
    });
    const closedEarlier = new Date(before.getTime() + 1000);
    const guardians = await legacyLink(claimed.id, before);
    const closed = await legacyLink(claimed.id, before, {
      revokedAt: closedEarlier,
    });
    const owners = await legacyLink(
      claimed.id,
      new Date(claimedAt.getTime() + DAY),
    );

    await migrate();

    expect((await row(guardians.id)).revokedAt).not.toBeNull();
    expect((await row(closed.id)).revokedAt).toEqual(closedEarlier);
    expect((await row(owners.id)).revokedAt).toBeNull();
  });
});
