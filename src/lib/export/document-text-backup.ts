/**
 * The text read out of a stored document, with both backup ends in one file.
 *
 * `DocumentContentIndex` was once filed as derived, "rebuilt by the indexer".
 * Nothing rebuilt it: a restore deleted every document and the index with
 * them, and the document chat, the content search and the lab reader found no
 * text until the person indexed each document again, which takes a provider.
 * The transcription is the result of a paid call, or came from the browser, so
 * it travels beside its document in a disaster-recovery file, as ciphertext.
 *
 * The blind search tokens do not travel. They are hashed under a subkey of the
 * active encryption key, so the restore derives them again from the text, the
 * way key rotation does.
 */
import { Buffer } from "node:buffer";

import type { Prisma } from "@/generated/prisma/client";
import {
  CONTENT_TOKENIZER_VERSION,
  decryptIndexText,
  decryptVerbatimText,
  tokeniseAndHash,
} from "@/lib/documents/content-index";
import {
  decodeEncryptedBytes,
  type RestoreContext,
} from "@/lib/export/restore-context";

export interface DocumentTextBackupEntry {
  /** Base64 of the already-encrypted BYTEA values. */
  textEncrypted: string;
  verbatimTextEncrypted: string | null;
  source: string;
  providerType: string | null;
  createdAt: string;
  updatedAt: string;
}

export const DOCUMENT_TEXT_SELECT = {
  textEncrypted: true,
  verbatimTextEncrypted: true,
  source: true,
  providerType: true,
  createdAt: true,
  updatedAt: true,
} as const satisfies Prisma.DocumentContentIndexSelect;

type DocumentTextRow = Prisma.DocumentContentIndexGetPayload<{
  select: typeof DOCUMENT_TEXT_SELECT;
}>;

/** Null says the document has no text, which an older file cannot say. */
export function serialiseDocumentText(
  row: DocumentTextRow | null,
): DocumentTextBackupEntry | null {
  if (!row) return null;
  return {
    textEncrypted: Buffer.from(row.textEncrypted).toString("base64"),
    verbatimTextEncrypted: row.verbatimTextEncrypted
      ? Buffer.from(row.verbatimTextEncrypted).toString("base64")
      : null,
    source: row.source,
    providerType: row.providerType,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * Write one restored document's text, or remember the document for a fresh
 * read after the commit (`outputs.documentsToRead`).
 *
 * `undefined` is a file from before the text travelled. Whether such a
 * document had text is on the document itself: an attempt that failed left its
 * reason. Text this host cannot open is left out rather than failing the
 * restore, since the document it was read from is there to be read again.
 */
export async function restoreDocumentText(
  ctx: RestoreContext,
  documentId: string,
  lastIndexOutcome: string | null | undefined,
  text: DocumentTextBackupEntry | null | undefined,
): Promise<void> {
  if (text === null) return;
  if (text === undefined) {
    if (!lastIndexOutcome) ctx.outputs.documentsToRead.push(documentId);
    return;
  }
  const textEncrypted = decodeEncryptedBytes(text.textEncrypted);
  const verbatimTextEncrypted = text.verbatimTextEncrypted
    ? decodeEncryptedBytes(text.verbatimTextEncrypted)
    : null;
  let searchTokens: string[];
  try {
    searchTokens = tokeniseAndHash(decryptIndexText(textEncrypted));
    if (verbatimTextEncrypted) decryptVerbatimText(verbatimTextEncrypted);
  } catch {
    ctx.outputs.documentsToRead.push(documentId);
    return;
  }
  await ctx.tx.documentContentIndex.create({
    data: {
      documentId,
      userId: ctx.ownerId,
      textEncrypted,
      verbatimTextEncrypted,
      searchTokens,
      source: text.source,
      providerType: text.providerType,
      tokenizerVersion: CONTENT_TOKENIZER_VERSION,
      createdAt: new Date(text.createdAt),
      updatedAt: new Date(text.updatedAt),
    },
    select: { id: true },
  });
}
