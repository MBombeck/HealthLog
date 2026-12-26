/**
 * Text that lands in a plain database column. PostgreSQL stores no NUL, and
 * half of a UTF-16 pair has no UTF-8 form, so it comes back as another text
 * than was sent. A value holding either fails its write however often it is
 * sent: refuse it where the entry is read, before it takes its neighbours
 * in the same statement down with it. Sealed text is stored as bytes and needs
 * no such check.
 */
import { z } from "zod/v4";

export function plainText() {
  return z.string().refine((v) => !/\0|\p{Surrogate}/u.test(v), {
    message: "Must not contain a NUL character or half a surrogate pair",
  });
}
