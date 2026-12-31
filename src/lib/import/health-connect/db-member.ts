/**
 * The database member of a Health Connect export ZIP: which one it is, and
 * what the archive's directory alone says against reading it. Asked by the
 * import before it extracts (`../unzip-export-xml.ts`) and by a folder read
 * before it fetches an archive (`src/lib/documents/folders/health-export.ts`),
 * so the two never disagree about what an export is.
 */

/**
 * Pre-flight refusal threshold for the central-directory's advertised
 * ratio. Legitimate Apple Health XML compresses at maybe 10–20× under
 * DEFLATE; anything claiming a 200× expansion is a synthesized bomb.
 * This is a coarse signal — the byte-counting cap on the streamed
 * inflate output (`streamEntryToFile()`) is the load-bearing
 * defence.
 */
export const MAX_COMPRESSION_RATIO = 200;

/** The one member of a Health Connect export ZIP the importer reads. */
const HEALTH_CONNECT_DB_MEMBER = "health_connect_export.db";

/**
 * Ceiling on the extracted Health Connect database. The export is a byte copy
 * of the phone's own database; years of minute-by-minute heart rate from a
 * watch put it in the hundreds of megabytes, and 4 GiB leaves room for that
 * while keeping a forged archive from filling the temp directory.
 */
export const MAX_HEALTH_CONNECT_DB_BYTES = 4 * 1024 * 1024 * 1024;

/**
 * Find `health_connect_export.db` among the archive's members. The Health
 * Connect app writes it as the archive's single entry; any folder in front of
 * it (an archive repacked on a computer) is tolerated.
 */
export function selectHealthConnectDbEntry<T extends { fileName: string }>(
  entries: readonly T[],
): T | null {
  return (
    entries.find(
      (e) =>
        !e.fileName.startsWith("__MACOSX/") &&
        !e.fileName.endsWith("/") &&
        e.fileName.split("/").at(-1)?.toLowerCase() ===
          HEALTH_CONNECT_DB_MEMBER,
    ) ?? null
  );
}

/**
 * The database member, or a throw naming why the import cannot read it: none
 * there, an unknown compression method, a declared size above `maxBytes`, or
 * a declared ratio above the zip-bomb threshold.
 */
export function checkedHealthConnectDbEntry<
  T extends {
    fileName: string;
    compressionMethod: number;
    compressedSize: number;
    uncompressedSize: number;
  },
>(entries: readonly T[], maxBytes = MAX_HEALTH_CONNECT_DB_BYTES): T {
  const entry = selectHealthConnectDbEntry(entries);
  if (!entry) {
    throw new Error(
      `not_health_connect: the archive has no ${HEALTH_CONNECT_DB_MEMBER} member — is this a Health Connect export?`,
    );
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    throw new Error(
      `Unsupported ZIP compression method ${entry.compressionMethod}` +
        ` for ${HEALTH_CONNECT_DB_MEMBER} (expected 0=stored or 8=deflate)`,
    );
  }
  if (entry.uncompressedSize > maxBytes) {
    throw new Error(
      `too_large: ${HEALTH_CONNECT_DB_MEMBER} declares ${entry.uncompressedSize} bytes` +
        ` — refusing to extract (cap is ${maxBytes} bytes).`,
    );
  }
  if (
    entry.compressedSize > 0 &&
    entry.uncompressedSize / entry.compressedSize > MAX_COMPRESSION_RATIO
  ) {
    throw new Error(
      `${HEALTH_CONNECT_DB_MEMBER} advertises a ${Math.round(entry.uncompressedSize / entry.compressedSize)}× compression ratio (cap is ${MAX_COMPRESSION_RATIO}×)` +
        " — refusing as a suspected zip bomb.",
    );
  }
  return entry;
}
