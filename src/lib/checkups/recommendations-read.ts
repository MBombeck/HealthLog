/**
 * The read behind `GET /api/measurement-reminders/recommendations`: loads what
 * the rules ask of one record and hands it to `resolveCheckupRecommendations`.
 *
 * The country and the put-away ids are the record owner's, stored with the
 * check-ups list (`User.moduleListLayoutJson`), so a delegate sees the same
 * block as the person it is about.
 *
 * Server-only.
 */
import { recommendationName } from "@/lib/checkups/recommendation-text";
import {
  resolveCheckupRecommendations,
  type AntigenDoses,
  type CheckupRecommendations,
} from "@/lib/checkups/recommendations";
import { prisma } from "@/lib/db";
import { coerceLocale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { isModuleEnabled } from "@/lib/modules/gate";
import { toLifeFactRevisionDto } from "@/lib/profile/health-facts";
import { computePackYears } from "@/lib/profile/life-derived";
import { storedModuleListLayout } from "@/lib/settings/module-list-layout";
import { ageInYears } from "@/lib/tz/date-only";
import { DEFAULT_TIMEZONE } from "@/lib/tz/format";
import type { TobaccoDetailValue } from "@/lib/validations/life-circumstances";
import { loadCustomVaccineLookup } from "@/lib/vaccinations/resolve-vaccine-entry";
import { deriveSeries } from "@/lib/vaccinations/series";
import type { AntigenSlug } from "@/lib/vaccinations/vaccine-catalog";

/** The logged doses by antigen, or null while the module is off. */
async function loadDoses(
  userId: string,
): Promise<Map<AntigenSlug, AntigenDoses> | null> {
  if (!(await isModuleEnabled(userId, "vaccinations"))) return null;
  const [records, customs] = await Promise.all([
    prisma.vaccinationRecord.findMany({
      where: { userId, deletedAt: null },
      select: {
        id: true,
        occurredAt: true,
        antigenSlug: true,
        customVaccineId: true,
        doseNumber: true,
        seriesDoses: true,
      },
    }),
    loadCustomVaccineLookup(prisma, userId),
  ]);
  const series = deriveSeries(records, customs);
  const doses = new Map<AntigenSlug, AntigenDoses>();
  for (const record of records) {
    for (const { antigen, position } of series.get(record.id) ?? []) {
      const known = doses.get(antigen);
      doses.set(antigen, {
        position: Math.max(position, known?.position ?? 0),
        latestAt:
          known && known.latestAt > record.occurredAt
            ? known.latestAt
            : record.occurredAt,
      });
    }
  }
  return doses;
}

export async function readCheckupRecommendations(
  userId: string,
  now: Date = new Date(),
): Promise<CheckupRecommendations> {
  const [user, facts, reminders, doses] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        dateOfBirth: true,
        gender: true,
        locale: true,
        timezone: true,
        moduleListLayoutJson: true,
      },
    }),
    prisma.healthProfileFactRevision.findMany({
      where: {
        userId,
        kind: { in: ["SMOKING_STATUS", "TOBACCO_DETAIL"] },
        validUntil: null,
        supersededByRevisionId: null,
      },
      select: {
        id: true,
        kind: true,
        valueEncrypted: true,
        validFrom: true,
        provenance: true,
        createdAt: true,
      },
    }),
    prisma.measurementReminder.findMany({
      where: {
        userId,
        deletedAt: null,
        // A booked visit is no check-up reminder, whatever it is called.
        origin: { not: "ENCOUNTER" },
      },
      select: {
        label: true,
        recommendationId: true,
        vaccinationAntigen: true,
        intervalDays: true,
        rrule: true,
        lastSatisfiedAt: true,
      },
    }),
    loadDoses(userId),
  ]);

  const answers = facts.map(toLifeFactRevisionDto);
  const answer = <T>(kind: string): T | null =>
    (answers.find((fact) => fact.kind === kind)?.value as T | undefined) ??
    null;
  const smokingStatus = answer<string>("SMOKING_STATUS");
  const detail = answer<TobaccoDetailValue>("TOBACCO_DETAIL");
  const { t } = getServerTranslator(coerceLocale(user?.locale));
  const prefs = storedModuleListLayout(user?.moduleListLayoutJson).vorsorge;

  return resolveCheckupRecommendations({
    choice: prefs?.recommendationCountry ?? null,
    hidden: prefs?.hiddenRecommendations ?? [],
    reminders,
    nameOf: (id) => recommendationName({ id }, t),
    doses,
    screening: {
      ageYears: ageInYears(
        user?.dateOfBirth,
        user?.timezone || DEFAULT_TIMEZONE,
        now,
      ),
      sex: user?.gender ?? null,
      smokingStatus,
      detail,
      packYears: computePackYears(smokingStatus, detail, now),
      locale: user?.locale ?? "en",
      now,
    },
  });
}
