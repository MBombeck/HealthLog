/**
 * Text that lands in a plain database column. PostgreSQL stores every
 * character but NUL, so a value holding one fails its write however often it
 * is sent: refuse it where the entry is read, before it takes its neighbours
 * in the same statement down with it. Sealed text is stored as bytes and needs
 * no such check.
 */
import { z } from "zod/v4";

export function plainText() {
  return z.string().refine((v) => !v.includes("\u0000"), {
    message: "Must not contain a NUL character",
  });
}
