import type { MePayload } from "@/hooks/use-auth";
import { apiPut } from "@/lib/api/api-fetch";
import { detectBrowserTimezone } from "@/lib/tz/format";

/**
 * A profile without a usable zone takes this device's, once, before the
 * account reaches a form. Only in the caller's own record: while another one
 * is open nothing is written, and the write itself (`onlyIfUnset`) never
 * replaces a zone. A failure keeps the server's stand-in and the next read
 * tries again.
 */
export async function withDeviceZoneIfUnset(
  data: MePayload,
): Promise<MePayload> {
  if (data.timezoneSet !== false || data.accountAccess?.active) return data;
  try {
    const { timezone } = await apiPut<{ timezone: string }>(
      "/api/auth/me/timezone",
      { timezone: detectBrowserTimezone(), onlyIfUnset: true },
    );
    return { ...data, timezone, timezoneSet: true };
  } catch {
    return data;
  }
}
