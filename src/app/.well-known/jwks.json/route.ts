/**
 * `GET /.well-known/jwks.json` — the public keys this instance signs SMART
 * Health Cards with (#1437).
 *
 * A verifier (Apple Health, a clinic's scanner, a browser-based checker) reads
 * a card's `iss`, fetches this document and checks the signature against the
 * key named by the card's `kid`. Retired keys stay here so the cards they
 * signed keep verifying; only public members are ever served
 * (`publishedJwks` rebuilds each key from `kty`, `crv`, `x`, `y`, `kid`).
 *
 * THE ONE CROSS-ORIGIN EXCEPTION. HealthLog answers no CORS anywhere: an
 * `Access-Control-Allow-Origin` on an authenticated route would let any page
 * read it with the visitor's cookie. The SMART Health Cards specification
 * requires this one document to be readable cross-origin, so this route, and
 * only this route, sends `Access-Control-Allow-Origin: *`. It is safe here
 * because the document is public by definition, carries no credential and no
 * per-person data, and reads no cookie. `cors-allow-origin-guard.test.ts`
 * fails when any other file sets the header.
 */
import { refuseOnKeyMismatch } from "@/lib/boot/key-mismatch-refusal";
import { publishedJwks } from "@/lib/health-cards/signing-key";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  // Outside `apiHandler`, so the boot key check is asked here: a process
  // holding the wrong encryption key serves nothing until it is fixed.
  const refusal = refuseOnKeyMismatch();
  if (refusal) return refusal;
  const jwks = await publishedJwks();
  return Response.json(jwks, {
    headers: {
      "Access-Control-Allow-Origin": "*",
      // Public and the same for every caller; a short shared cache keeps a
      // scanner burst off the database while a new key still appears soon.
      "Cache-Control": "public, max-age=300",
    },
  });
}
