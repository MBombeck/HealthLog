/**
 * The JSON import brings the account's own mood tags up to the import
 * ceiling, the same one the Daylio import uses (`custom-tag-limits.ts`), not
 * the cap for tags made by hand: an account that imported a few hundred
 * tags can move its backup to another account and keep every link. A file
 * that would take the account past the ceiling is refused whole, before the
 * first row is written.
 */
import { beforeAll, describe, expect, it, vi } from "vitest";

import { POST as importJson } from "@/app/api/import/route";
import {
  MAX_CUSTOM_TAGS_PER_USER,
  MAX_IMPORTED_CUSTOM_TAGS_PER_USER,
} from "@/lib/mood/custom-tag-limits";
import { encryptCustomLabel } from "@/lib/mood/custom-tags";
import { streamFullBackupJson } from "@/lib/export/full-backup-stream";

import { callRoute } from "../kit/call-route";
import { makeSession, makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

vi.mock("@/lib/jobs/boss-instance", () => ({
  getGlobalBoss: vi.fn(() => null),
}));

const prisma = getPrismaClient();
const TAGS = 120;

let backup: Record<string, unknown>;

beforeAll(async () => {
  await truncateAllTables(prisma);
  const owner = await makeUser({ timezone: "Europe/Berlin" });
  await prisma.moodTag.createMany({
    data: Array.from({ length: TAGS }, (_, i) => ({
      categoryId: "mtc_custom",
      key: `custom:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      labelKey: `custom:00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
      labelEncrypted: encryptCustomLabel(`activity ${i}`),
      kind: "BINARY" as const,
      userId: owner.id,
    })),
  });
  const tags = await prisma.moodTag.findMany({
    where: { userId: owner.id },
    select: { id: true },
  });
  // An entry links at most 30 tags: four entries carry all of them.
  for (let day = 0; day < TAGS / 30; day++) {
    const entry = await prisma.moodEntry.create({
      data: {
        userId: owner.id,
        date: `2026-12-0${day + 1}`,
        tz: "Europe/Berlin",
        mood: "GUT",
        score: 4,
        moodLoggedAt: new Date(`2026-12-0${day + 1}T18:00:00Z`),
      },
    });
    await prisma.moodEntryTagLink.createMany({
      data: tags
        .slice(day * 30, day * 30 + 30)
        .map((t) => ({ moodEntryId: entry.id, moodTagId: t.id })),
    });
  }
  let text = "";
  await streamFullBackupJson(prisma, owner.id, (chunk) => {
    text += chunk;
  });
  backup = JSON.parse(text);
});

async function importAs(user: { id: string }) {
  const full = await prisma.user.findUniqueOrThrow({ where: { id: user.id } });
  return callRoute<Record<string, unknown>>(importJson, {
    method: "POST",
    route: "/api/import",
    body: backup,
    auth: await makeSession(full),
  });
}

describe("JSON import, own mood tags", () => {
  it("brings every own tag past the hand-made cap, with every link", async () => {
    expect(TAGS).toBeGreaterThan(MAX_CUSTOM_TAGS_PER_USER);
    const user = await makeUser({ timezone: "Europe/Berlin" });
    const res = await importAs(user);
    expect(res.status).toBe(200);
    expect(res.data).not.toHaveProperty("droppedTagKeys");
    expect(await prisma.moodTag.count({ where: { userId: user.id } })).toBe(
      TAGS,
    );
    expect(
      await prisma.moodEntryTagLink.count({
        where: { moodEntry: { userId: user.id } },
      }),
    ).toBe(TAGS);
  });

  it("refuses a file past the import ceiling whole, before writing", async () => {
    const user = await makeUser({ timezone: "Europe/Berlin" });
    const held = MAX_IMPORTED_CUSTOM_TAGS_PER_USER - TAGS + 1;
    await prisma.moodTag.createMany({
      data: Array.from({ length: held }, (_, i) => ({
        categoryId: "mtc_custom",
        key: `custom:held-${user.id}-${i}`,
        labelKey: `custom:held-${user.id}-${i}`,
        labelEncrypted: encryptCustomLabel(`held ${i}`),
        kind: "BINARY" as const,
        userId: user.id,
      })),
    });
    const res = await importAs(user);
    expect(res.status).toBe(422);
    expect(res.meta?.errorCode).toBe("import.mood_tags.too_many");
    expect(await prisma.moodTag.count({ where: { userId: user.id } })).toBe(
      held,
    );
    expect(await prisma.moodEntry.count({ where: { userId: user.id } })).toBe(
      0,
    );
  });
});
