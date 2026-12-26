/**
 * The claim a request holds on its `Idempotency-Key`, and the one way to use
 * it up for a create whose answer cannot be stored.
 *
 * `withIdempotency` (`src/lib/idempotency.ts`) replays a stored answer. An
 * answer carrying a freshly minted secret is never stored, so without the
 * helper below the claim is released when the handler returns and a repeat
 * mints a second valid credential. `createOncePerKey` writes the row and marks
 * the key as used in one transaction: both hold or neither does.
 */
import { decrypt, encrypt } from "@/lib/crypto";
import { prisma } from "@/lib/db";
import type { Prisma } from "@/generated/prisma/client";

/** How long a completed cell answers for its key. */
export const TTL_MS = 24 * 60 * 60 * 1000;

/**
 * Sentinel `responseStatus` for a claimed-but-not-yet-completed row. A
 * real HTTP status is never 0, so `findCached` can distinguish an
 * in-flight claim from a cached response without a schema change.
 */
export const PENDING_STATUS = 0;

export interface IdempotencyContext {
  userId: string;
  key: string;
  method: string;
  path: string;
  /** See `requestFingerprint`. Never the body itself. */
  fingerprint: string;
}

/**
 * Encrypt a cached response body at rest.
 *
 * The replay cache stores the response verbatim, and the PHI-returning creates
 * echo their own decrypted DTO — cycle day-log free text, reproductive-intent
 * fields, mood notes, allergy reactions. That is exactly what the `*Encrypted`
 * columns exist to protect, and it was sitting in cleartext for 24 hours in a
 * column that lands in every backup. The secret-shaped-body guard did not catch
 * it because health data is not secret-SHAPED.
 */
export function encryptCachedBody(body: string): string | null {
  if (body.length === 0) return body;
  try {
    return encrypt(body);
  } catch {
    // The crypto loader is deliberately fail-closed: no key, malformed key map
    // or unknown key id all throw rather than silently writing plaintext. The
    // replay cache is an accelerator, not a correctness guarantee, so the right
    // response is to skip caching — never to store the body unprotected, and
    // never to fail the caller's write over a cache we could not populate.
    return null;
  }
}

/**
 * Read a cached body back, tolerating rows written before encryption.
 *
 * `decrypt` throws on anything that is not a well-formed envelope, so a legacy
 * plaintext row falls through to being returned as-is. Those rows age out
 * within the 24h replay window.
 */
export function decryptCachedBody(stored: string): string {
  if (stored.length === 0) return stored;
  try {
    return decrypt(stored);
  } catch {
    return stored;
  }
}

/** The claim each running request won, for as long as the request lives. */
const claims = new WeakMap<Request, IdempotencyContext>();

export function registerClaim(request: Request, ctx: IdempotencyContext): void {
  claims.set(request, ctx);
}

/**
 * The claim expired under a slow handler and another request took the key.
 * Thrown inside the transaction, so nothing this request created survives;
 * `withIdempotency` answers it as the in-flight conflict it is.
 */
export class ClaimLostError extends Error {
  constructor() {
    super("The idempotency claim was lost before the row was created");
    this.name = "ClaimLostError";
  }
}

/**
 * Create a row whose answer carries a secret, at most once per key.
 *
 * With a claimed key, the row and the used key commit together. From then on a
 * repeat gets the 409 stored here, whether or not the first answer ever left
 * the server: `idempotency.already_created`, the sentence from `message` and
 * the id of the row. If the create fails, the claim is released with it and
 * the same key works again. Without a key this is a plain create.
 *
 * `message` is worded for the person, since a client may show it as it is.
 */
export async function createOncePerKey<T>(
  request: Request,
  options: {
    create: (db: Prisma.TransactionClient) => Promise<T>;
    idOf: (row: T) => string;
    message: () => Promise<string>;
  },
): Promise<T> {
  const claim = claims.get(request);
  if (!claim) return options.create(prisma);

  const error = await options.message();
  return prisma.$transaction(async (tx) => {
    const row = await options.create(tx);
    const body = JSON.stringify({
      data: null,
      error,
      meta: {
        errorCode: "idempotency.already_created",
        id: options.idOf(row),
      },
    });
    const { count } = await tx.idempotencyKey.updateMany({
      where: {
        userId: claim.userId,
        key: claim.key,
        method: claim.method,
        path: claim.path,
        requestFingerprint: claim.fingerprint,
        responseStatus: PENDING_STATUS,
      },
      data: {
        responseStatus: 409,
        // A fixed sentence and a row id: storable as it is where encryption is
        // not available, and the mark must not be lost.
        responseBody: encryptCachedBody(body) ?? body,
        expiresAt: new Date(Date.now() + TTL_MS),
      },
    });
    if (count === 0) throw new ClaimLostError();
    return row;
  });
}
