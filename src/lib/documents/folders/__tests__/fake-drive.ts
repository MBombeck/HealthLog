/**
 * An in-memory Google Drive for tests (#1617): the token endpoint and the
 * three Drive v3 reads the folder source uses, behind the same transport
 * signature the client takes in production.
 *
 * It verifies what Google verifies before it answers: the assertion's
 * signature against the service account's public key, its audience and its
 * scope, and the bearer token on every Drive call. Tokens can be expired
 * (`expireTokens`) to make the client refresh, answers can be queued ahead
 * (`failNext`) to make it retry, and files can be removed to stand for a
 * deletion at the source.
 */
import {
  createHash,
  createPublicKey,
  generateKeyPairSync,
  verify,
} from "node:crypto";

import type { ServiceAccountKey } from "../drive-key";

export interface FakeDriveFile {
  id: string;
  name: string;
  mimeType: string;
  bytes: Buffer;
  md5Checksum?: string | null;
  /** When its content last changed; the epoch when a test does not care. */
  modifiedTime?: string;
  /** The size Drive lists, where a test needs another than the bytes have. */
  listedSize?: number;
}

export interface QueuedAnswer {
  status: number;
  retryAfter?: string;
  body?: unknown;
}

export const FAKE_FOLDER_ID = "1FolderIdForTests0123456789";
export const FAKE_SA_EMAIL = "reader@healthlog-test.iam.gserviceaccount.com";

/** A fresh RSA key and the service account JSON Google would hand out. */
export function makeServiceAccount(): {
  json: string;
  key: ServiceAccountKey;
  publicKeyPem: string;
} {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const privateKeyPem = privateKey
    .export({ type: "pkcs8", format: "pem" })
    .toString();
  const json = JSON.stringify({
    type: "service_account",
    project_id: "healthlog-test",
    private_key_id: "0123456789abcdef0123456789abcdef01234567",
    private_key: privateKeyPem,
    client_email: FAKE_SA_EMAIL,
    client_id: "100000000000000000000",
    // Ignored by HealthLog on purpose: the token endpoint is a constant.
    token_uri: "https://attacker.example/token",
  });
  return {
    json,
    key: {
      clientEmail: FAKE_SA_EMAIL,
      privateKeyId: "0123456789abcdef0123456789abcdef01234567",
      privateKeyPem,
    },
    publicKeyPem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

export function createFakeDrive(publicKeyPem: string) {
  const state = {
    folderId: FAKE_FOLDER_ID,
    /** The folder is shared with the service account. */
    shared: true,
    folderMimeType: "application/vnd.google-apps.folder",
    files: [] as FakeDriveFile[],
    pageSize: 100,
    tokensIssued: 0,
    validTokens: new Set<string>(),
    /** Answers handed out, in order, before the real one (Drive API only). */
    failNext: [] as QueuedAnswer[],
    /** Files Drive lists and does not hand out, by id. */
    refusedDownloads: new Map<string, { status: number; reason: string }>(),
    /** The token endpoint refuses every assertion (a deleted key). */
    refuseAssertions: false,
    requests: [] as Array<{ method: string; url: string }>,
    /** Bytes of files handed out so far. */
    bytesServed: 0,
  };

  function json(
    body: unknown,
    status = 200,
    headers: Record<string, string> = {},
  ) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  }

  function checkAssertion(assertion: string): boolean {
    const [h, c, s] = assertion.split(".");
    if (!h || !c || !s) return false;
    const ok = verify(
      "RSA-SHA256",
      Buffer.from(`${h}.${c}`),
      createPublicKey(publicKeyPem),
      Buffer.from(s, "base64url"),
    );
    if (!ok) return false;
    const claims = JSON.parse(Buffer.from(c, "base64url").toString()) as {
      aud?: string;
      scope?: string;
      iss?: string;
    };
    return (
      claims.aud === "https://oauth2.googleapis.com/token" &&
      claims.scope === "https://www.googleapis.com/auth/drive.readonly" &&
      claims.iss === FAKE_SA_EMAIL
    );
  }

  async function transport(url: string, init: RequestInit): Promise<Response> {
    const method = init.method ?? "GET";
    state.requests.push({ method, url });
    const target = new URL(url);

    if (target.origin === "https://oauth2.googleapis.com") {
      const form = new URLSearchParams(String(init.body ?? ""));
      if (
        state.refuseAssertions ||
        form.get("grant_type") !==
          "urn:ietf:params:oauth:grant-type:jwt-bearer" ||
        !checkAssertion(form.get("assertion") ?? "")
      ) {
        return json({ error: "invalid_grant" }, 400);
      }
      state.tokensIssued += 1;
      const token = `ya29.fake-${state.tokensIssued}`;
      state.validTokens.add(token);
      return json({
        access_token: token,
        expires_in: 3599,
        token_type: "Bearer",
      });
    }

    if (target.origin !== "https://www.googleapis.com") {
      throw new Error(`fake drive: unexpected host ${target.origin}`);
    }
    const auth = (init.headers as Record<string, string> | undefined)
      ?.Authorization;
    const token = auth?.startsWith("Bearer ") ? auth.slice(7) : "";
    if (!state.validTokens.has(token)) {
      return json({ error: { code: 401, status: "UNAUTHENTICATED" } }, 401);
    }
    const queued = state.failNext.shift();
    if (queued) {
      return json(
        queued.body ?? { error: { code: queued.status } },
        queued.status,
        queued.retryAfter ? { "retry-after": queued.retryAfter } : {},
      );
    }

    const path = target.pathname;
    if (path === "/drive/v3/files") {
      const q = target.searchParams.get("q") ?? "";
      const parent = /^'([A-Za-z0-9_-]+)' in parents and trashed = false$/.exec(
        q,
      );
      if (!parent || parent[1] !== state.folderId || !state.shared) {
        return json({ files: [] });
      }
      const size = Number(target.searchParams.get("pageSize") ?? 100);
      const pageSize = Math.min(size, state.pageSize);
      const offset = Number(target.searchParams.get("pageToken") ?? 0);
      const page = state.files.slice(offset, offset + pageSize);
      const next = offset + pageSize < state.files.length;
      // Drive answers with the fields asked for and no others.
      const asked = target.searchParams.get("fields") ?? "";
      return json({
        files: page.map((f) => ({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          ...(f.md5Checksum === null
            ? {}
            : { md5Checksum: f.md5Checksum ?? md5(f.bytes) }),
          size: String(f.listedSize ?? f.bytes.byteLength),
          ...(asked.includes("modifiedTime")
            ? { modifiedTime: f.modifiedTime ?? new Date(0).toISOString() }
            : {}),
        })),
        ...(next ? { nextPageToken: String(offset + pageSize) } : {}),
      });
    }
    const one = /^\/drive\/v3\/files\/([A-Za-z0-9_-]+)$/.exec(path);
    if (one) {
      const id = one[1];
      if (target.searchParams.get("alt") === "media") {
        const refused = state.refusedDownloads.get(id);
        if (refused) {
          const { status, reason } = refused;
          return json(
            { error: { code: status, errors: [{ reason }] } },
            status,
          );
        }
        const file = state.files.find((f) => f.id === id);
        if (!file || !state.shared) return json({ error: { code: 404 } }, 404);
        const range = (init.headers as Record<string, string> | undefined)
          ?.Range;
        const from = Number(/^bytes=(\d+)-$/.exec(range ?? "")?.[1] ?? 0);
        state.bytesServed += file.bytes.byteLength - from;
        if (from > 0) {
          const part = file.bytes.subarray(from);
          return new Response(new Uint8Array(part), {
            status: 206,
            headers: { "content-length": String(part.byteLength) },
          });
        }
        return new Response(new Uint8Array(file.bytes), {
          status: 200,
          headers: { "content-length": String(file.bytes.byteLength) },
        });
      }
      if (id === state.folderId && state.shared) {
        return json({
          id,
          name: "Health",
          mimeType: state.folderMimeType,
          trashed: false,
        });
      }
      return json({ error: { code: 404, message: "File not found" } }, 404);
    }
    return json({ error: { code: 404 } }, 404);
  }

  return {
    state,
    transport,
    /** Every token handed out so far stops working (an hour has passed). */
    expireTokens() {
      state.validTokens.clear();
    },
    downloads(): number {
      return state.requests.filter(
        (r) => new URL(r.url).searchParams.get("alt") === "media",
      ).length;
    },
  };
}

function md5(bytes: Buffer): string {
  return createHash("md5").update(bytes).digest("hex");
}

export const PDF = (tag: string) =>
  Buffer.from(`%PDF-1.7\n% ${tag}\n1 0 obj\n<<>>\nendobj\n%%EOF\n`);
