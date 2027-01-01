import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { resolveInjectionSiteForWrite } from "@/lib/medications/injection-site-write";
import type { InjectionSiteKey } from "@/lib/medications/injection-sites";
import type { IntakeEditRefusal } from "@/lib/medications/update-intake-event";

/**
 * #169 — the injection site an edit sets, validated the way a new dose's site
 * is (`resolveInjectionSiteForWrite`), except that a site the write could not
 * keep is refused rather than dropped: an edit that names a site and gets back
 * a dose without one would be a silent failure. `null` clears and is always
 * allowed; `undefined` leaves the site alone.
 */
export async function resolveEditedInjectionSite(
  ctx: { user: { id: string }; medicationId: string; eventId: string },
  submitted: InjectionSiteKey | null | undefined,
  taken: boolean,
): Promise<
  IntakeEditRefusal | { ok: true; site: InjectionSiteKey | null | undefined }
> {
  if (submitted === undefined || submitted === null) {
    return { ok: true, site: submitted };
  }
  const [medication, owner] = await Promise.all([
    prisma.medication.findFirst({
      where: { id: ctx.medicationId, userId: ctx.user.id },
      select: {
        deliveryForm: true,
        trackInjectionSites: true,
        allowedInjectionSites: true,
      },
    }),
    prisma.user.findUnique({
      where: { id: ctx.user.id },
      select: { globalExcludedInjectionSites: true },
    }),
  ]);
  const resolution = resolveInjectionSiteForWrite({
    submitted,
    taken,
    deliveryForm: medication?.deliveryForm ?? "ORAL",
    trackInjectionSites: medication?.trackInjectionSites ?? false,
    allowedInjectionSites: (medication?.allowedInjectionSites ??
      []) as InjectionSiteKey[],
    globalExcludedInjectionSites: (owner?.globalExcludedInjectionSites ??
      []) as InjectionSiteKey[],
  });
  if (resolution.kind === "ok" && resolution.site === submitted) {
    return { ok: true, site: submitted };
  }
  annotate({
    action: { name: "medication.intake.injection_site.disallowed" },
    meta: { medication_id: ctx.medicationId, event_id: ctx.eventId },
  });
  return {
    ok: false,
    message: "Injection site is not allowed for this dose",
    errorCode: "medications.intake.injection_site.disallowed",
  };
}
