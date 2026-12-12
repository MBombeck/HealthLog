/**
 * The reads and checks the treatment-series routes and the visit routes share.
 *
 * A series' progress is its sessions, so every read here goes through
 * {@link loadSeriesSessions}: one grouped query for however many series a
 * response carries, never one per series.
 */
import type { Prisma } from "@/generated/prisma/client";

import { listTargetsBySource, replaceTargets } from "@/lib/links";
import type { LinkedTarget } from "@/lib/links/link-service";
import { dayKeyAsUtcMidnight } from "@/lib/tz/date-only";
import { userDayKey } from "@/lib/tz/format";

import { sessionNumbers, type SeriesSessionFact } from "./derive";
import {
  decryptSeriesText,
  toTreatmentSeriesDTO,
  type EncounterSeriesRefDTO,
  type TreatmentSeriesDTO,
  type TreatmentSeriesWithRelations,
} from "./dto";

type Db = Prisma.TransactionClient;

export const TREATMENT_SERIES_INCLUDE = {
  prescriber: true,
  performer: true,
} as const satisfies Prisma.TreatmentSeriesInclude;

/**
 * The live conditions of each series, in link order, read through the link
 * service like a visit's: one grouped read for the whole page.
 */
export async function loadSeriesConditions(
  db: Db,
  userId: string,
  seriesIds: readonly string[],
): Promise<Map<string, LinkedTarget[]>> {
  return listTargetsBySource(db, {
    userId,
    sourceKind: "treatmentSeries",
    sourceIds: [...seriesIds],
    targetKind: "conditionEpisode",
  });
}

/**
 * Whether every id names a live condition of the caller. A series write that
 * names one that does not is refused whole, before anything is written, as
 * naming an unknown condition always has been on a series.
 */
export async function ownsLiveEpisodes(
  db: Db,
  userId: string,
  episodeIds: readonly string[],
): Promise<boolean> {
  if (episodeIds.length === 0) return true;
  const unique = [...new Set(episodeIds)];
  const owned = await db.illnessEpisode.count({
    where: { id: { in: unique }, userId, deletedAt: null },
  });
  return owned === unique.length;
}

/**
 * The set an edit through the deprecated single `episodeId` stands for. A
 * client that knows one condition per series sees the first (`condition` on
 * the read), so the field replaces that one and leaves the rest: sending back
 * the condition it read changes nothing, null drops only the first, and a
 * series edited on the iPhone keeps what the web linked besides.
 */
export async function legacyEpisodeIds(
  db: Db,
  userId: string,
  seriesId: string,
  episodeId: string | null,
): Promise<string[]> {
  const current =
    (await loadSeriesConditions(db, userId, [seriesId]))
      .get(seriesId)
      ?.map((target) => target.id) ?? [];
  const rest = current.slice(1).filter((id) => id !== episodeId);
  return episodeId === null ? rest : [episodeId, ...rest];
}

/**
 * Make the series' conditions exactly `episodeIds`, through the link service
 * that replaces a visit's: the same cap and the same ownership narrowing. A
 * link to a condition in the trash stays, since no reader shows it.
 */
export async function replaceSeriesConditions(
  db: Db,
  userId: string,
  seriesId: string,
  episodeIds: string[],
): Promise<void> {
  await replaceTargets(db, {
    userId,
    sourceKind: "treatmentSeries",
    sourceId: seriesId,
    targetKind: "conditionEpisode",
    targetIds: episodeIds,
  });
}

/** The live sessions of each series, grouped by series id. */
export async function loadSeriesSessions(
  db: Db,
  userId: string,
  seriesIds: readonly string[],
): Promise<Map<string, SeriesSessionFact[]>> {
  const out = new Map<string, SeriesSessionFact[]>();
  if (seriesIds.length === 0) return out;
  const rows = await db.encounter.findMany({
    where: { userId, deletedAt: null, seriesId: { in: [...seriesIds] } },
    select: { id: true, occurredAt: true, status: true, seriesId: true },
  });
  for (const row of rows) {
    if (!row.seriesId) continue;
    const list = out.get(row.seriesId) ?? [];
    list.push({ id: row.id, occurredAt: row.occurredAt, status: row.status });
    out.set(row.seriesId, list);
  }
  return out;
}

/** Series rows → DTOs, with their sessions read in one query. */
export async function toTreatmentSeriesDTOs(
  db: Db,
  userId: string,
  rows: readonly TreatmentSeriesWithRelations[],
  context: { timezone: string; illnessVisible: boolean; now?: Date },
): Promise<TreatmentSeriesDTO[]> {
  const now = context.now ?? new Date();
  const ids = rows.map((row) => row.id);
  const [sessions, conditions] = await Promise.all([
    loadSeriesSessions(db, userId, ids),
    loadSeriesConditions(db, userId, ids),
  ]);
  const today = userDayKey(now, context.timezone);
  return rows.map((row) =>
    toTreatmentSeriesDTO(
      row,
      sessions.get(row.id) ?? [],
      conditions.get(row.id) ?? [],
      { now, today, illnessVisible: context.illnessVisible },
    ),
  );
}

/**
 * Open series first (newest start first), then the finished ones, the same
 * way the visits list puts what is coming above what happened.
 */
export function orderSeries(list: TreatmentSeriesDTO[]): TreatmentSeriesDTO[] {
  const open = (s: TreatmentSeriesDTO) =>
    s.status === "PLANNED" || s.status === "ACTIVE" ? 0 : 1;
  return [...list].sort(
    (a, b) =>
      open(a) - open(b) ||
      (a.startsOn < b.startsOn ? 1 : a.startsOn > b.startsOn ? -1 : 0) ||
      (a.id < b.id ? -1 : 1),
  );
}

/**
 * The series reference each visit carries, for a page of visits.
 *
 * Reads every live session of the series involved (not only the page), since
 * a session's number counts the sessions before it wherever they sit.
 */
export async function loadEncounterSeriesRefs(
  db: Db,
  userId: string,
  encounters: ReadonlyArray<{ id: string; seriesId: string | null }>,
): Promise<Map<string, EncounterSeriesRefDTO>> {
  const out = new Map<string, EncounterSeriesRefDTO>();
  const seriesIds = [
    ...new Set(encounters.flatMap((e) => (e.seriesId ? [e.seriesId] : []))),
  ];
  if (seriesIds.length === 0) return out;
  const [series, sessions] = await Promise.all([
    db.treatmentSeries.findMany({
      where: { id: { in: seriesIds }, userId },
      select: {
        id: true,
        titleEncrypted: true,
        plannedSessions: true,
        deletedAt: true,
      },
    }),
    loadSeriesSessions(db, userId, seriesIds),
  ]);
  const byId = new Map(series.map((s) => [s.id, s]));
  const numbers = new Map<string, Map<string, number>>();
  for (const [seriesId, facts] of sessions) {
    numbers.set(seriesId, sessionNumbers(facts));
  }
  for (const encounter of encounters) {
    if (!encounter.seriesId) continue;
    const row = byId.get(encounter.seriesId);
    // A deleted series is not shown on its sessions; restoring it brings the
    // reference back, since the column was never cleared.
    if (!row || row.deletedAt !== null) continue;
    out.set(encounter.id, {
      id: row.id,
      title: decryptSeriesText(row.titleEncrypted, "title"),
      sessionNumber: numbers.get(row.id)?.get(encounter.id) ?? null,
      plannedSessions: row.plannedSessions,
    });
  }
  return out;
}

/** A live series the caller owns, or undefined. */
export async function resolveOwnedSeries(
  db: Db,
  userId: string,
  seriesId: string,
): Promise<{ id: string } | undefined> {
  const row = await db.treatmentSeries.findUnique({
    where: { id: seriesId },
    select: { id: true, userId: true, deletedAt: true },
  });
  if (!row || row.userId !== userId || row.deletedAt !== null) return undefined;
  return { id: row.id };
}

/**
 * The `series` relation write a visit edit names: undefined to leave it,
 * a disconnect for null, a connect for a live series the caller owns, and a
 * refusal for anything else.
 */
export async function seriesRelationUpdate(
  db: Db,
  userId: string,
  seriesId: string | null | undefined,
): Promise<Prisma.EncounterUpdateInput["series"] | "unknown-series"> {
  if (seriesId === undefined) return undefined;
  if (seriesId === null) return { disconnect: true };
  const series = await resolveOwnedSeries(db, userId, seriesId);
  return series ? { connect: { id: series.id } } : "unknown-series";
}

/** A `YYYY-MM-DD` key as the `@db.Date` value Prisma writes. */
export function dayToDate(key: string): Date {
  return dayKeyAsUtcMidnight(key);
}
