/**
 * A medication as one client can show it (#2278). The web and an app that
 * names `medication.topical` get `TOPICAL` and `applications` as they are. An
 * app released before them has no word for either, so it gets `OTHER` and the
 * dose in words; `editFromClient` keeps what it was not shown when it saves.
 */
import type { SessionUser } from "@/lib/auth/session-user";
import { readsNewerNames } from "@/lib/http/newer-names";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import type { Locale } from "@/lib/i18n/config";

import { shownDeliveryForm } from "./delivery-form";
import { wordUnmeasuredDose } from "./dose-wording";

type Body = object;

function wordedDose<T>(row: T, locale: Locale): T {
  const dose = (row as { dose?: unknown }).dose;
  return typeof dose === "string"
    ? { ...row, dose: wordUnmeasuredDose(dose, locale) }
    : row;
}

/** One medication body for an app without the newer names. */
export function medicationForOlderApp<T extends Body>(
  body: T,
  locale: Locale,
): T {
  const source = body as Record<string, unknown>;
  const out: Record<string, unknown> = { ...wordedDose(source, locale) };
  for (const key of ["schedules", "recordedSchedules"]) {
    const rows = source[key];
    if (Array.isArray(rows)) {
      out[key] = rows.map((row) => wordedDose(row, locale));
    }
  }
  if (source.deliveryForm === "TOPICAL") out.deliveryForm = "OTHER";
  return out as T;
}

/** The shaping the caller of this request needs, resolved once per answer. */
export async function medicationShaper(
  auth: { authMethod: "cookie" | "bearer"; actor: Pick<SessionUser, "locale"> },
  request: Request,
): Promise<<T extends Body>(body: T) => T> {
  if (readsNewerNames(auth, request, "medication.topical")) {
    return (body) => body;
  }
  const locale = await resolveServerLocale({ userLocale: auth.actor.locale });
  return (body) => medicationForOlderApp(body, locale);
}

/**
 * An edit without what the client could not know: an older app is shown
 * `OTHER` for a cream and sends it back with every save, which must not turn
 * `TOPICAL` into `OTHER`. Any other form it names is a choice and is kept.
 */
export function editFromClient<T extends { deliveryForm?: string }>(
  data: T,
  stored: Parameters<typeof shownDeliveryForm>[0],
  auth: { authMethod: "cookie" | "bearer" },
  request: Request,
): T {
  if (
    data.deliveryForm === "OTHER" &&
    shownDeliveryForm(stored) === "TOPICAL" &&
    !readsNewerNames(auth, request, "medication.topical")
  ) {
    return { ...data, deliveryForm: undefined };
  }
  return data;
}
