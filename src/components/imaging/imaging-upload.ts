"use client";

/**
 * Upload a report or an image from the exam's sheet into the document vault,
 * filed as kind `IMAGING` on the exam's day.
 */
import { uploadToVault } from "@/components/documents/vault-upload";
import type { UploadResult } from "@/components/documents/vault-utils";

/** What the exam's upload accepts: the vault's PDF and picture types. */
export const IMAGING_UPLOAD_ACCEPT = "application/pdf,image/jpeg,image/png";

export async function uploadImagingDocument(
  file: File,
  examDay: string | null,
  signal?: AbortSignal,
): Promise<UploadResult> {
  return uploadToVault(
    file,
    { kind: "IMAGING", documentDate: examDay },
    signal,
  );
}
