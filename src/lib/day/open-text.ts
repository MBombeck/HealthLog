import { decryptFromBytes } from "@/lib/ai/coach/bytes-codec";
import { getEvent } from "@/lib/logging/context";

/** Decrypt a free-text column for the response, or null with a warning. */
export function openText(
  buf: Uint8Array | null | undefined,
  what: string,
): string | null {
  if (!buf || buf.byteLength === 0) return null;
  try {
    return decryptFromBytes(buf);
  } catch (err) {
    getEvent()?.addWarning(
      `day ${what} decrypt failed: ${err instanceof Error ? err.message : String(err)}`,
    );
    return null;
  }
}
