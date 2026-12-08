/**
 * Issue one SMART Health Card from the owner's own rows (#1437).
 *
 * Every selected id must be a live row of the caller's record: one that is
 * missing, deleted or someone else's refuses the whole card rather than
 * signing a smaller one the person did not ask for. The card is verified
 * against the published key set before it leaves, so a card that the
 * instance's own JWKS cannot verify is never handed out.
 */
import { prisma } from "@/lib/db";
import { resolveEffectiveReferenceRange } from "@/lib/labs/reference-range";
import { dateOnlyKey } from "@/lib/tz/date-only";

import {
  buildHealthCardBundle,
  healthCardPayload,
  type CardLabResult,
  type CardVaccination,
} from "./bundle";
import { signHealthCardJws, verifyHealthCardJws } from "./jws";
import { healthCardQrStrings } from "./qr";
import { getActiveSigningKey, publishedJwks } from "./signing-key";

export type IssueOutcome =
  | {
      ok: true;
      jws: string;
      qr: string[];
      kid: string;
      labCount: number;
      vaccinationCount: number;
    }
  | { ok: false; reason: "item_not_found" | "name_missing" | "empty_result" };

function named(value: string | null | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export async function issueHealthCard(input: {
  userId: string;
  iss: string;
  labResultIds: readonly string[];
  vaccinationIds: readonly string[];
  now?: Date;
}): Promise<IssueOutcome> {
  const now = input.now ?? new Date();
  const labIds = [...new Set(input.labResultIds)];
  const doseIds = [...new Set(input.vaccinationIds)];

  const [user, labs, doses] = await Promise.all([
    prisma.user.findUnique({
      where: { id: input.userId },
      select: { fullName: true, displayName: true, dateOfBirth: true },
    }),
    labIds.length === 0
      ? []
      : prisma.labResult.findMany({
          where: { userId: input.userId, id: { in: labIds }, deletedAt: null },
          select: {
            analyte: true,
            value: true,
            valueText: true,
            unit: true,
            takenAt: true,
            referenceLow: true,
            referenceHigh: true,
            sourceReferenceLow: true,
            sourceReferenceHigh: true,
            sourceReferenceText: true,
            sourceUnit: true,
            sourceValue: true,
            biomarker: { select: { name: true } },
          },
        }),
    doseIds.length === 0
      ? []
      : prisma.vaccinationRecord.findMany({
          where: { userId: input.userId, id: { in: doseIds }, deletedAt: null },
          select: {
            occurredAt: true,
            antigenSlug: true,
            vaccineName: true,
            lotNumber: true,
            customVaccine: { select: { name: true, deletedAt: true } },
          },
        }),
  ]);

  if (labs.length !== labIds.length || doses.length !== doseIds.length) {
    return { ok: false, reason: "item_not_found" };
  }
  const name = named(user?.fullName) ?? named(user?.displayName);
  if (!name) return { ok: false, reason: "name_missing" };

  const labResults: CardLabResult[] = labs.map((r) => {
    const range = resolveEffectiveReferenceRange(
      r.referenceLow,
      r.referenceHigh,
      r,
    );
    return {
      analyte: r.analyte,
      markerName: r.biomarker?.name ?? null,
      value: r.value,
      valueText: r.valueText,
      unit: r.unit,
      takenAt: r.takenAt,
      referenceLow: range.low,
      referenceHigh: range.high,
    };
  });
  const vaccinations: CardVaccination[] = doses.map((d) => ({
    occurredAt: d.occurredAt,
    antigenSlug: d.antigenSlug,
    vaccineName: d.vaccineName,
    customVaccineName:
      d.customVaccine && d.customVaccine.deletedAt === null
        ? d.customVaccine.name
        : null,
    lotNumber: d.lotNumber,
  }));
  const content = {
    patient: {
      name,
      // The birth date is a date-only value.
      birthDate: user?.dateOfBirth ? dateOnlyKey(user.dateOfBirth) : null,
    },
    vaccinations,
    labResults,
  };
  const bundle = buildHealthCardBundle(content);
  if (!bundle) return { ok: false, reason: "empty_result" };

  const key = await getActiveSigningKey(now);
  const jws = signHealthCardJws(
    healthCardPayload(input.iss, now, content, bundle),
    key,
  );
  const { keys } = await publishedJwks({ fresh: true });
  if (!verifyHealthCardJws(jws, keys)) {
    throw new Error("issued health card does not verify against the key set");
  }
  return {
    ok: true,
    jws,
    qr: healthCardQrStrings(jws),
    kid: key.kid,
    labCount: labResults.length,
    vaccinationCount: vaccinations.length,
  };
}
