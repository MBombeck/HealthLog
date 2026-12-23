import { timingSafeEqual } from "node:crypto";

/**
 * Compare a secret or a signature with what a caller sent, in constant time.
 * The lengths are compared as bytes: `timingSafeEqual` throws on unequal
 * buffers, and two strings of one length differ in bytes as soon as one holds
 * a character outside ASCII.
 */
export function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  return left.length === right.length && timingSafeEqual(left, right);
}
