/**
 * Which file a Paperless-ngx import takes.
 *
 * Paperless keeps two versions of a document it could archive: the original
 * upload and an archived PDF/A that carries Paperless's own OCR text layer.
 * The archived one is the default, because that text layer is what lets
 * HealthLog read values out of a scan without a model. A document Paperless
 * could not archive (an image it was told not to convert, an e-mail, a
 * failed OCR run) has no archived version, and the original is taken instead.
 *
 * The signal is `archived_file_name` in the document JSON: Paperless fills it
 * exactly when `has_archive_version` is true and returns `null` otherwise.
 * The download endpoint itself is no signal, since `/download/` without
 * `?original=true` quietly serves the original when there is no archive.
 *
 * `scripts/import-documents.mjs` runs outside the app and carries the same
 * rule in its own `paperlessFile`; the two are kept in step by their tests.
 */

export type PaperlessFileVersion = "archived" | "original";

export interface PaperlessFileChoice {
  /** The download path below the instance's base URL. */
  path: string;
  /** The version actually taken. */
  version: PaperlessFileVersion;
  /** The archived version was wanted and Paperless has none. */
  fellBack: boolean;
  /** The file name to store the document under, if one is known. */
  filename: string | null;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

/** `scan.jpg` becomes `scan.pdf`: the archived file is always a PDF. */
function asPdfName(name: string): string {
  const dot = name.lastIndexOf(".");
  return `${dot > 0 ? name.slice(0, dot) : name}.pdf`;
}

export function paperlessFile(
  sourceId: string,
  doc: { archived_file_name?: unknown; original_file_name?: unknown },
  wanted: PaperlessFileVersion = "archived",
): PaperlessFileChoice {
  const base = `/api/documents/${encodeURIComponent(sourceId)}/download/`;
  const original = text(doc.original_file_name);
  const archived = text(doc.archived_file_name);
  if (wanted === "archived" && archived) {
    return {
      path: base,
      version: "archived",
      fellBack: false,
      filename: original ? asPdfName(original) : archived,
    };
  }
  return {
    path: `${base}?original=true`,
    version: "original",
    fellBack: wanted === "archived",
    filename: original,
  };
}
