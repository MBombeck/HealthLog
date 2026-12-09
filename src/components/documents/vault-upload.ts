"use client";

/**
 * Put one file in the document vault from somewhere other than the vault:
 * the POST the vault uses, with its busy-retry. `aiRead=defer`, so nothing
 * sends the file to a model on its own; the person can still read it from
 * the vault.
 */
import { apiFetchRaw } from "@/lib/api/api-fetch";
import { randomId } from "@/lib/random-id";
import type { InboundDocumentKindValue } from "@/lib/documents/inbound-constants";

import { uploadWithBusyRetry } from "./upload-busy-retry";
import { parseUploadResponse, type UploadResult } from "./vault-utils";

export async function uploadToVault(
  file: File,
  fields: {
    kind: InboundDocumentKindValue;
    title?: string;
    /** `YYYY-MM-DD`; the vault files it under this day. */
    documentDate?: string | null;
  },
  signal?: AbortSignal,
): Promise<UploadResult> {
  return uploadWithBusyRetry(
    async () => {
      const form = new FormData();
      form.append("file", file);
      form.append("kind", fields.kind);
      form.append("aiRead", "defer");
      if (fields.title) form.append("title", fields.title);
      if (fields.documentDate) form.append("documentDate", fields.documentDate);
      const answer = await apiFetchRaw("/api/documents/inbound", {
        method: "POST",
        headers: { "Idempotency-Key": randomId() },
        body: form,
      });
      return parseUploadResponse(
        answer.status,
        await answer.text(),
        answer.headers.get("Retry-After"),
      );
    },
    { signal },
  );
}
