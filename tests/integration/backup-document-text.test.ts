/**
 * The text read out of a document, through a real copy and a real restore.
 *
 * The restore deletes the vault and writes it back, and the text hangs off the
 * document row. It used to stay out of the copy as something "the indexer
 * rebuilds", which nothing did: the document chat answered 422 and the search
 * found nothing until each document was indexed again with a provider.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { encrypt, encryptBytes } from "@/lib/crypto";
import {
  hashQueryTokens,
  loadDocumentChatText,
  upsertContentIndex,
} from "@/lib/documents/content-index";
import { writeAccountCopy } from "@/lib/export/account-copy";
import { buildFullBackupPayload } from "@/lib/export/full-backup-payload";
import { restoreBackup } from "@/lib/export/restore-backup";
import { STORED_BACKUP_SELECT } from "@/lib/export/stored-backup";
import { getGlobalBoss, setGlobalBoss } from "@/lib/jobs/boss-instance";
import type { DocumentIndexPayload } from "@/lib/jobs/document-index";
import { enqueueBootTimeIndexRetry } from "@/lib/jobs/document-index-retry";

import { makeUser } from "../kit/factories";
import { getPrismaClient, truncateAllTables } from "./setup";

const TEXT = "Ferritin: 41 ng/mL. Nächste Kontrolle im März.";
const sent: DocumentIndexPayload[] = [];
const previousBoss = getGlobalBoss();

beforeEach(async () => {
  sent.length = 0;
  setGlobalBoss({
    send: async (queue: string, data: DocumentIndexPayload) => {
      if (queue === "document-index") sent.push(data);
      return "job";
    },
  } as unknown as NonNullable<typeof previousBoss>);
  await truncateAllTables(getPrismaClient());
});
afterEach(() => setGlobalBoss(previousBoss));

/** One document that was read, one whose read failed. */
async function vault() {
  const prisma = getPrismaClient();
  const user = await makeUser();
  for (const [id, outcome] of [
    ["doc-read", null],
    ["doc-failed", "local-empty"],
  ] as const) {
    await prisma.inboundDocument.create({
      data: {
        id,
        userId: user.id,
        kind: "LAB_RESULT",
        mimeType: "application/pdf",
        byteSize: 8,
        contentEncrypted: Uint8Array.from(
          encryptBytes(Buffer.from("%PDF-1.7")),
        ),
        contentCodec: "binary2",
        lastIndexAttemptAt: new Date("2026-07-01T08:00:00.000Z"),
        lastIndexOutcome: outcome,
      },
    });
  }
  await upsertContentIndex({
    userId: user.id,
    documentId: "doc-read",
    text: TEXT,
    source: "vision",
    providerType: "OPENAI",
  });
  return user;
}

const restore = async (userId: string, id: string) =>
  restoreBackup({
    backup: await getPrismaClient().dataBackup.findUniqueOrThrow({
      where: { id },
      select: STORED_BACKUP_SELECT,
    }),
    actorUserId: userId,
    ipAddress: null,
    restoreInstanceSettings: false,
  });

/** The account's file as an older or damaged one, stored like an upload. */
async function storedFile(
  userId: string,
  change: (document: Record<string, unknown>) => void,
): Promise<string> {
  const { payload } = await buildFullBackupPayload(getPrismaClient(), userId, {
    purpose: "disaster-recovery",
  });
  const file = JSON.parse(JSON.stringify(payload)) as {
    documents: Array<Record<string, unknown>>;
  };
  file.documents.forEach(change);
  const row = await getPrismaClient().dataBackup.create({
    data: {
      userId,
      type: "MANUAL_UPLOAD_1",
      data: encrypt(JSON.stringify(file)),
    },
  });
  return row.id;
}

const index = (documentId: string) =>
  getPrismaClient().documentContentIndex.findUnique({
    where: { documentId },
    omit: { id: true, searchTokens: true },
  });

describe("a document's text", () => {
  it("comes back with its document, readable, findable and unread by anybody", async () => {
    const user = await vault();
    const before = await index("doc-read");
    const copy = await writeAccountCopy(
      getPrismaClient(),
      user.id,
      "WEEKLY_AUTO",
    );
    // Gone from the account, so the file is the only place it can come from.
    await getPrismaClient().documentContentIndex.deleteMany();

    expect(await restore(user.id, copy.id)).toMatchObject({ ok: true });
    expect(await index("doc-read")).toEqual(before);
    expect(await loadDocumentChatText(user.id, "doc-read")).toEqual({
      text: TEXT,
      source: "verbatim",
    });
    expect(
      await getPrismaClient().inboundDocument.count({
        where: {
          contentIndex: {
            is: { searchTokens: { hasSome: hashQueryTokens("Kontrolle") } },
          },
        },
      }),
    ).toBe(1);
    expect(await index("doc-failed")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("is read again on this server alone when neither the file nor the account has it", async () => {
    const user = await vault();
    const id = await storedFile(user.id, (document) => {
      delete document.contentIndex;
    });
    await getPrismaClient().documentContentIndex.deleteMany();
    expect(await restore(user.id, id)).toMatchObject({ ok: true });
    expect(sent).toMatchObject([{ documentId: "doc-read", localOnly: true }]);
    expect(sent).toHaveLength(1);
  });

  it("stays, and nothing is read, when the file is from before it travelled", async () => {
    const user = await vault();
    const before = await index("doc-read");
    const id = await storedFile(user.id, (document) => {
      delete document.contentIndex;
    });
    expect(await restore(user.id, id)).toMatchObject({ ok: true });
    expect(await index("doc-read")).toEqual(before);
    expect(sent).toEqual([]);
  });

  it("is read again, and the restore goes on, when this host cannot open it", async () => {
    const user = await vault();
    const garbage = Buffer.from("v1.not-a-ciphertext-at-all").toString(
      "base64",
    );
    const id = await storedFile(user.id, (document) => {
      const text = document.contentIndex as Record<string, unknown> | null;
      if (text) text.textEncrypted = garbage;
    });
    expect(await restore(user.id, id)).toMatchObject({ ok: true });
    expect(await getPrismaClient().inboundDocument.count()).toBe(2);
    expect(await index("doc-read")).toBeNull();
    expect(sent).toMatchObject([{ documentId: "doc-read", localOnly: true }]);
  });

  it("is found missing at boot after a restore that had dropped it", async () => {
    await vault();
    expect(await enqueueBootTimeIndexRetry()).toEqual({ enqueued: 0 });
    await getPrismaClient().documentContentIndex.deleteMany();
    expect(await enqueueBootTimeIndexRetry()).toEqual({ enqueued: 1 });
    expect(sent).toMatchObject([{ documentId: "doc-read", localOnly: true }]);
  });

  it("stays out of the portable export", async () => {
    const user = await vault();
    const { payload } = await buildFullBackupPayload(
      getPrismaClient(),
      user.id,
      { purpose: "portable-export" },
    );
    expect(JSON.stringify(payload)).not.toContain("contentIndex");
  });
});
