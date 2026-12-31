/**
 * The Google Drive v3 wire, by hand (#1617): a service account's access token
 * and the three reads a folder source needs. No Google SDK.
 *
 *   - `POST https://oauth2.googleapis.com/token` with a signed assertion
 *     (`./drive-key.ts`) for a read-only token;
 *   - `GET /drive/v3/files/{folderId}` to check the folder is one and is shared;
 *   - `GET /drive/v3/files?q='<folderId>' in parents and trashed = false`,
 *     page by page;
 *   - `GET /drive/v3/files/{id}?alt=media` for a file's bytes.
 *
 * Every call goes through `safeFetch` with the host pinned to a public address
 * and redirects refused (the hosts are constants; nothing a person types ends
 * up in a URL other than the folder and file ids, which are checked against
 * the id alphabet first). Each call has a timeout and every body a byte cap.
 *
 * The token is held for this client's lifetime, one read of one folder, and
 * fetched again when Drive answers 401 (an hour-old token mid-read). A 429, a
 * 5xx and Drive's own rate-limit 403 are retried with a growing wait,
 * honouring `Retry-After`; past the last try the read ends `rate_limited` or
 * `upstream_error` and the source backs off. Nothing from an answer's body is
 * logged or stored beyond the closed outcome.
 */
import { readBoundedBody } from "@/lib/labs/ocr-upload";
import { safeFetch } from "@/lib/safe-fetch";

import {
  GOOGLE_TOKEN_URL,
  signAssertion,
  type ServiceAccountKey,
} from "./drive-key";
import { DRIVE_FOLDER_ID, type DocumentFolderOutcome } from "./types";

export const DRIVE_API_BASE = "https://www.googleapis.com/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";
const JSON_MAX_BYTES = 1024 * 1024;
const ERROR_BODY_MAX_BYTES = 8 * 1024;
const JSON_TIMEOUT_MS = 15_000;
export const DRIVE_DOWNLOAD_TIMEOUT_MS = 10 * 60 * 1000;
const PAGE_SIZE = 100;
/** Tries of one request before a 429 or 5xx ends the read. */
export const DRIVE_MAX_TRIES = 4;
const RETRY_BASE_MS = 1000;
const RETRY_MAX_MS = 30_000;

/** A read of the folder ended on a closed outcome. */
export class DriveError extends Error {
  constructor(
    readonly outcome: DocumentFolderOutcome,
    readonly upstreamStatus?: number,
    /** Drive's machine reason for a 403, when it gave one. */
    readonly reason: string | null = null,
  ) {
    super(`google drive: ${outcome}`);
    this.name = "DriveError";
  }
}

/**
 * Drive will not hand out this one file: it was deleted after the listing, its
 * owner switched downloads off, or Google flagged it. Says nothing about the
 * folder, so the read goes on with the next file.
 */
export class DriveFileRefused extends Error {
  constructor(
    readonly upstreamStatus: number,
    readonly reason: string | null = null,
  ) {
    super(`google drive: file refused (${upstreamStatus})`);
    this.name = "DriveFileRefused";
  }

  /**
   * The refusal is about these bytes and stands until somebody changes the
   * file or its settings. Any other 403 (a quota, a reason not known here)
   * may pass on its own.
   */
  get lasting(): boolean {
    return this.reason !== null && LASTING_REASONS.has(this.reason);
  }
}

/** One file of the folder as Drive lists it. */
export interface DriveFile {
  id: string;
  name: string;
  mimeType: string;
  /** Absent for Google's own formats (Docs, Sheets), which are never read. */
  md5Checksum: string | null;
  size: number | null;
  /** When its content last changed, epoch ms; 0 when Drive did not say. */
  modifiedMs: number;
}

export type DriveTransport = (
  url: string,
  init: RequestInit,
  timeoutMs: number,
) => Promise<Response>;

/** The production wire: `safeFetch`, public host pinned, no redirects. */
export const safeFetchTransport: DriveTransport = (url, init, timeoutMs) =>
  safeFetch(
    url,
    { ...init, redirect: "manual" },
    {
      requirePublicHost: true,
      timeoutMs,
    },
  );

export interface DriveClientOptions {
  transport?: DriveTransport;
  /** The wait between tries; replaced in tests. */
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // nothing to release
  }
}

async function readJson(response: Response): Promise<unknown> {
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > JSON_MAX_BYTES) {
    await discard(response);
    throw new DriveError("upstream_error", response.status);
  }
  try {
    const bytes = await readBoundedBody(response.body, JSON_MAX_BYTES);
    return JSON.parse(new TextDecoder().decode(bytes)) as unknown;
  } catch {
    throw new DriveError("upstream_error", response.status);
  }
}

/** The machine reason of a Drive error body (`error.errors[0].reason`). */
async function errorReason(response: Response): Promise<string | null> {
  try {
    const bytes = await readBoundedBody(response.body, ERROR_BODY_MAX_BYTES);
    const body = JSON.parse(new TextDecoder().decode(bytes)) as {
      error?: unknown;
    };
    if (typeof body.error === "string") return body.error.slice(0, 64);
    const nested = body.error as
      { errors?: Array<{ reason?: unknown }>; status?: unknown } | undefined;
    const reason = nested?.errors?.[0]?.reason;
    if (typeof reason === "string") return reason.slice(0, 64);
    return typeof nested?.status === "string"
      ? nested.status.slice(0, 64)
      : null;
  } catch {
    return null;
  }
}

const LASTING_REASONS = new Set([
  "cannotDownloadFile",
  "cannotDownloadAbusiveFile",
]);
const RATE_LIMIT_REASONS = new Set([
  "rateLimitExceeded",
  "userRateLimitExceeded",
  "RESOURCE_EXHAUSTED",
]);
const API_DISABLED_REASONS = new Set([
  "accessNotConfigured",
  "SERVICE_DISABLED",
]);

/** The wait before try `attempt + 1`: `Retry-After` if sane, else doubling. */
export function retryDelayMs(
  attempt: number,
  retryAfter: string | null,
): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, RETRY_MAX_MS);
  }
  return Math.min(RETRY_BASE_MS * 2 ** attempt, RETRY_MAX_MS);
}

export class DriveClient {
  private token: string | null = null;
  private readonly transport: DriveTransport;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => Date;

  constructor(
    private readonly key: ServiceAccountKey,
    options: DriveClientOptions = {},
  ) {
    this.transport = options.transport ?? safeFetchTransport;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? (() => new Date());
  }

  /** A fresh access token, kept for the rest of this client's calls. */
  private async refreshToken(): Promise<string> {
    const body = new URLSearchParams({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion: signAssertion(this.key, this.now()),
    });
    const response = await this.send(
      GOOGLE_TOKEN_URL,
      {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: body.toString(),
      },
      JSON_TIMEOUT_MS,
      false,
    );
    if (!response.ok) {
      // `invalid_grant` is a deleted or disabled key, `unauthorized_client` a
      // key without access: both are the key's fault, not the network's.
      await discard(response);
      throw new DriveError(
        response.status === 400 || response.status === 401
          ? "auth_refused"
          : "upstream_error",
        response.status,
      );
    }
    const json = (await readJson(response)) as { access_token?: unknown };
    if (typeof json.access_token !== "string" || json.access_token === "") {
      throw new DriveError("upstream_error", response.status);
    }
    this.token = json.access_token;
    return this.token;
  }

  /**
   * One request with the retry rules: a 429, a 5xx or a network failure is
   * tried again after a wait; with `authed`, a 401 fetches a new token once.
   * Returns the first answer that is none of those (or the last one).
   */
  private async send(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    authed: boolean,
  ): Promise<Response> {
    let refreshed = false;
    for (let attempt = 0; ; attempt++) {
      const headers: Record<string, string> = {
        ...(init.headers as Record<string, string> | undefined),
      };
      if (authed) {
        headers.Authorization = `Bearer ${this.token ?? (await this.refreshToken())}`;
      }
      let response: Response;
      try {
        response = await this.transport(url, { ...init, headers }, timeoutMs);
      } catch {
        if (attempt + 1 >= DRIVE_MAX_TRIES) throw new DriveError("unreachable");
        await this.sleep(retryDelayMs(attempt, null));
        continue;
      }
      if (response.status >= 300 && response.status < 400) {
        await discard(response);
        throw new DriveError("upstream_error", response.status);
      }
      if (authed && response.status === 401 && !refreshed) {
        await discard(response);
        refreshed = true;
        this.token = null;
        attempt -= 1; // a token refresh is not a retry
        continue;
      }
      let retry = response.status === 429 || response.status >= 500;
      let rateLimited = response.status === 429;
      if (response.status === 403) {
        const reason = await errorReason(response);
        if (reason && RATE_LIMIT_REASONS.has(reason)) {
          retry = true;
          rateLimited = true;
        } else if (reason && API_DISABLED_REASONS.has(reason)) {
          throw new DriveError("api_disabled", 403);
        } else {
          throw new DriveError("auth_refused", 403, reason);
        }
      }
      if (!retry) return response;
      if (attempt + 1 >= DRIVE_MAX_TRIES) {
        await discard(response);
        throw new DriveError(
          rateLimited ? "rate_limited" : "upstream_error",
          response.status,
        );
      }
      const wait = retryDelayMs(attempt, response.headers.get("retry-after"));
      await discard(response);
      await this.sleep(wait);
    }
  }

  private get(
    url: string,
    timeoutMs = JSON_TIMEOUT_MS,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    return this.send(url, { method: "GET", headers }, timeoutMs, true);
  }

  /** Throws unless `folderId` names a folder this account can see. */
  async checkFolder(folderId: string): Promise<{ name: string }> {
    if (!DRIVE_FOLDER_ID.test(folderId)) {
      throw new DriveError("folder_not_found");
    }
    const params = new URLSearchParams({
      fields: "id,name,mimeType,trashed",
      supportsAllDrives: "true",
    });
    const response = await this.get(
      `${DRIVE_API_BASE}/files/${folderId}?${params}`,
    );
    if (response.status === 404) {
      await discard(response);
      throw new DriveError("folder_not_found", 404);
    }
    if (response.status === 401) {
      await discard(response);
      throw new DriveError("auth_refused", 401);
    }
    if (!response.ok) {
      await discard(response);
      throw new DriveError("upstream_error", response.status);
    }
    const body = (await readJson(response)) as {
      name?: unknown;
      mimeType?: unknown;
      trashed?: unknown;
    };
    if (body.trashed === true) throw new DriveError("folder_not_found");
    if (body.mimeType !== FOLDER_MIME) throw new DriveError("not_a_folder");
    return { name: typeof body.name === "string" ? body.name : "" };
  }

  /** The files directly in the folder, one page at a time. */
  async *listFolder(folderId: string): AsyncGenerator<DriveFile[]> {
    if (!DRIVE_FOLDER_ID.test(folderId)) {
      throw new DriveError("folder_not_found");
    }
    let pageToken: string | null = null;
    // A Drive page token is opaque; the loop ends on its absence, and a
    // server that keeps handing one out is cut off after a sane number.
    for (let page = 0; page < 1000; page++) {
      const params = new URLSearchParams({
        q: `'${folderId}' in parents and trashed = false`,
        fields:
          "nextPageToken,files(id,name,mimeType,md5Checksum,size,modifiedTime)",
        pageSize: String(PAGE_SIZE),
        orderBy: "createdTime",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      });
      const response = await this.get(`${DRIVE_API_BASE}/files?${params}`);
      if (response.status === 404) {
        await discard(response);
        throw new DriveError("folder_not_found", 404);
      }
      if (response.status === 401) {
        await discard(response);
        throw new DriveError("auth_refused", 401);
      }
      if (!response.ok) {
        await discard(response);
        throw new DriveError("upstream_error", response.status);
      }
      const body = (await readJson(response)) as {
        files?: unknown;
        nextPageToken?: unknown;
      };
      yield Array.isArray(body.files) ? body.files.flatMap(toDriveFile) : [];
      pageToken =
        typeof body.nextPageToken === "string" && body.nextPageToken !== ""
          ? body.nextPageToken
          : null;
      if (!pageToken) return;
    }
  }

  /**
   * A file's bytes as a stream, from byte `start` on. A 403 or 404 is about
   * this file alone ({@link DriveFileRefused}), and so is a 416, a file that
   * shrank since the listing: the folder answered at the start of the read.
   */
  async download(fileId: string, start = 0): Promise<Response> {
    if (!DRIVE_FOLDER_ID.test(fileId)) throw new DriveFileRefused(404);
    let response: Response;
    try {
      response = await this.get(
        `${DRIVE_API_BASE}/files/${fileId}?alt=media&supportsAllDrives=true`,
        DRIVE_DOWNLOAD_TIMEOUT_MS,
        start > 0 ? { Range: `bytes=${start}-` } : {},
      );
    } catch (err) {
      if (
        err instanceof DriveError &&
        err.outcome === "auth_refused" &&
        err.upstreamStatus === 403
      ) {
        throw new DriveFileRefused(403, err.reason);
      }
      throw err;
    }
    if (!response.ok || !response.body) {
      await discard(response);
      if (response.status === 404 || response.status === 416) {
        throw new DriveFileRefused(response.status);
      }
      throw new DriveError("upstream_error", response.status);
    }
    return response;
  }
}

function toDriveFile(raw: unknown): DriveFile[] {
  if (!raw || typeof raw !== "object") return [];
  const file = raw as Record<string, unknown>;
  if (typeof file.id !== "string" || !DRIVE_FOLDER_ID.test(file.id)) return [];
  if (typeof file.name !== "string" || file.name === "") return [];
  const size = typeof file.size === "string" ? Number(file.size) : Number.NaN;
  const modified = Date.parse(String(file.modifiedTime));
  return [
    {
      id: file.id,
      name: file.name.slice(0, 255),
      mimeType: typeof file.mimeType === "string" ? file.mimeType : "",
      md5Checksum:
        typeof file.md5Checksum === "string" &&
        /^[a-f0-9]{32}$/.test(file.md5Checksum)
          ? file.md5Checksum
          : null,
      size: Number.isFinite(size) && size >= 0 ? size : null,
      modifiedMs: Number.isFinite(modified) ? modified : 0,
    },
  ];
}
