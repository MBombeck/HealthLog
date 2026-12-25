import type { MePayload } from "@/hooks/use-auth";
import { apiPut } from "@/lib/api/api-fetch";
import { detectBrowserTimezone, isValidTimezone } from "@/lib/tz/format";

/** The account waits for the write, so a dead line must not hold it long. */
const WRITE_TIMEOUT_MS = 5_000;

/**
 * A profile without a usable zone takes this device's, once, before the
 * account reaches a form. Only in the caller's own record: while another one
 * is open nothing is written, and the write itself (`onlyIfUnset`) never
 * replaces a zone. A failure keeps the server's stand-in and the next read
 * tries again; a device whose own zone is unknown offers none.
 */
export async function withDeviceZoneIfUnset(
  data: MePayload,
): Promise<MePayload> {
  if (data.timezoneSet !== false || data.accountAccess?.active) return data;
  const device = detectBrowserTimezone();
  if (!isValidTimezone(device)) return data;
  try {
    const { timezone } = await apiPut<{ timezone: string }>(
      "/api/auth/me/timezone",
      { timezone: device, onlyIfUnset: true },
      { signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) },
    );
    return { ...data, timezone, timezoneSet: true };
  } catch {
    return data;
  }
}
