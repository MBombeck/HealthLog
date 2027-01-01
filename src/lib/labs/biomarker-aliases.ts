/**
 * The other spellings of a marker, stored per account in
 * `biomarker_aliases`.
 *
 * `nameFolded` is `foldForMatch(name)` and unique per account, so one spelling
 * resolves to one marker. An alias equal to its own marker's name (folded) is
 * never stored: the name already resolves.
 *
 * Sources: `MERGE` (a merged marker's name), `IMPORT_CHOICE` (a name mapped to
 * a marker on a scan or document review), `MANUAL` (typed on the marker).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { foldForMatch } from "@/lib/i18n/fold-for-match";

import { catalogKeyForName } from "./analyte-match";
import { loadMarkerIndex, resolveInIndex } from "./biomarker-resolve";
import { addsToName } from "./marker-name-match";
import { leavesSpecimenOut } from "./specimen";

type AliasClient = Pick<PrismaClient, "biomarkerAlias" | "biomarker">;
type AliasTx = Prisma.TransactionClient;

/** Longest alias, matching the column. */
export const BIOMARKER_ALIAS_MAX_LENGTH = 120;

/**
 * The key an alias answers to, from its name. Compare stored rows by this and
 * not by their `nameFolded`: a row written before "ı" folded to "i" still
 * holds the old key, and the same spelling would be stored a second time.
 */
export function aliasKey(name: string): string {
  return foldForMatch(name).slice(0, BIOMARKER_ALIAS_MAX_LENGTH);
}

/**
 * The aliases of each marker, sorted, without the marker's own name. One read
 * for the whole set, so a list of markers costs one query.
 */
export async function aliasNamesByMarker(
  client: Pick<PrismaClient, "biomarkerAlias">,
  userId: string,
  markers: ReadonlyArray<{ id: string; name: string }>,
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (markers.length === 0) return out;
  const rows = await client.biomarkerAlias.findMany({
    where: { userId, biomarkerId: { in: markers.map((m) => m.id) } },
    select: { biomarkerId: true, name: true },
  });
  const ownFold = new Map(markers.map((m) => [m.id, foldForMatch(m.name)]));
  for (const row of rows) {
    if (aliasKey(row.name) === ownFold.get(row.biomarkerId)) continue;
    const list = out.get(row.biomarkerId) ?? [];
    list.push(row.name);
    out.set(row.biomarkerId, list);
  }
  for (const list of out.values()) {
    list.sort((a, b) => a.localeCompare(b, "en", { sensitivity: "base" }));
  }
  return out;
}

/** What blocks an alias: another marker's name or another marker's alias. */
export interface AliasConflict {
  alias: string;
  biomarkerId: string;
}

/**
 * The first alias in `names` that another marker of the account already
 * answers to, by name or alias; null when none does.
 */
export async function findAliasConflict(
  client: AliasClient | AliasTx,
  userId: string,
  biomarkerId: string,
  names: readonly string[],
): Promise<AliasConflict | null> {
  if (names.length === 0) return null;
  const folds = new Map(names.map((n) => [aliasKey(n), n]));
  const [markers, aliases] = await Promise.all([
    client.biomarker.findMany({
      where: { userId, id: { not: biomarkerId } },
      select: { id: true, name: true },
    }),
    client.biomarkerAlias.findMany({
      where: { userId, biomarkerId: { not: biomarkerId } },
      select: { biomarkerId: true, name: true },
    }),
  ]);
  for (const marker of markers) {
    const hit = folds.get(foldForMatch(marker.name));
    if (hit !== undefined) return { alias: hit, biomarkerId: marker.id };
  }
  for (const alias of aliases) {
    const hit = folds.get(aliasKey(alias.name));
    if (hit !== undefined)
      return { alias: hit, biomarkerId: alias.biomarkerId };
  }
  return null;
}

/**
 * Make `names` the marker's aliases: what is listed stays (keeping where it
 * came from) or is added as `MANUAL`, what is not listed is removed. The list
 * is the whole set the marker answers to, as `aliases` on the marker reads it;
 * the caller has already checked it for conflicts.
 */
export async function replaceAliases(
  tx: AliasTx,
  userId: string,
  marker: { id: string; name: string },
  names: readonly string[],
): Promise<void> {
  const ownFold = foldForMatch(marker.name);
  const wanted = new Map<string, string>();
  for (const raw of names) {
    const name = raw.trim();
    const folded = aliasKey(name);
    if (!folded || folded === ownFold || wanted.has(folded)) continue;
    wanted.set(folded, name);
  }
  const existing = await tx.biomarkerAlias.findMany({
    where: { userId, biomarkerId: marker.id },
    select: { id: true, name: true },
  });
  const stale = existing
    .filter((row) => !wanted.has(aliasKey(row.name)))
    .map((row) => row.id);
  if (stale.length > 0) {
    await tx.biomarkerAlias.deleteMany({
      where: { userId, id: { in: stale } },
    });
  }
  const kept = new Set(existing.map((row) => aliasKey(row.name)));
  const fresh = [...wanted].filter(([folded]) => !kept.has(folded));
  if (fresh.length > 0) {
    await tx.biomarkerAlias.createMany({
      data: fresh.map(([nameFolded, name]) => ({
        userId,
        biomarkerId: marker.id,
        name: name.slice(0, BIOMARKER_ALIAS_MAX_LENGTH),
        nameFolded,
        source: "MANUAL",
      })),
    });
  }
}

/** Whether the catalog knows the name and the marker, and not as one analyte. */
function namesAnotherAnalyte(
  marker: { name: string; analyteKey: string | null },
  name: string,
): boolean {
  const printed = catalogKeyForName(name);
  const own = catalogKeyForName(marker.name) ?? marker.analyteKey;
  return printed !== null && own !== null && printed !== own;
}

/**
 * Remember a name the person mapped to a marker on a review screen, so the
 * next report with the same spelling resolves without asking. A spelling
 * already attached to another marker moves to this one: the choice is the
 * person's latest word on it. The marker's own name is not stored, and neither
 * is another marker's: a name always resolves before an alias, so such an
 * alias could never answer, and it would block the next edit of the marker's
 * aliases as taken. A name the catalog knows for another analyte is not stored
 * either: "Natrium" filed under Potassium is a misread that was put right, and
 * as a spelling it would send every later sodium value there, in the same
 * unit. For the same reason a name stays unlearned when the catalog already
 * brings it to another marker of the account ("Bilirubin" to the total one,
 * though this value went to the direct one), and when the marker's name is
 * this name with something added. Returns whether an alias was written.
 */
export async function rememberImportAlias(
  client: AliasClient,
  userId: string,
  marker: { id: string; name: string; analyteKey: string | null },
  printedName: string,
): Promise<boolean> {
  const name = printedName.trim().slice(0, BIOMARKER_ALIAS_MAX_LENGTH);
  const nameFolded = aliasKey(name);
  if (!nameFolded || nameFolded === foldForMatch(marker.name)) return false;
  if (namesAnotherAnalyte(marker, name)) return false;
  // "pH" picked once for "pH (urine)" must not send the next blood pH there.
  if (addsToName(name, marker.name) || leavesSpecimenOut(marker.name, name)) {
    return false;
  }
  const { markers, aliases } = await loadMarkerIndex(client, userId);
  const others = markers.filter((other) => other.id !== marker.id);
  if (others.some((other) => foldForMatch(other.name) === nameFolded)) {
    return false;
  }
  // Where the name goes without the spelling this choice may move. Read
  // without a unit: once learned, it answers whatever the unit is.
  const today = resolveInIndex(
    { markers, aliases: aliases.filter((a) => a.nameFolded !== nameFolded) },
    name,
  );
  if (today && today.marker.id !== marker.id) return false;
  // The same spelling under an older key would keep answering beside this one.
  const known = aliases.filter((a) => a.nameFolded === nameFolded);
  if (known.length > 0) {
    await client.biomarkerAlias.deleteMany({
      where: {
        userId,
        name: { in: known.map((a) => a.name) },
        nameFolded: { not: nameFolded },
      },
    });
  }
  await client.biomarkerAlias.upsert({
    where: { userId_nameFolded: { userId, nameFolded } },
    create: {
      userId,
      biomarkerId: marker.id,
      name,
      nameFolded,
      source: "IMPORT_CHOICE",
    },
    update: { biomarkerId: marker.id, name, source: "IMPORT_CHOICE" },
  });
  return true;
}

/**
 * The names, folded, that one review files under more than one marker: a
 * report that prints "pH" for the blood and for the urine. Such a name says
 * nothing about the marker, so it is not remembered for either.
 */
export function namesOfSeveralMarkers(
  rows: Iterable<{ printed: string; marker: string }>,
): ReadonlySet<string> {
  const first = new Map<string, string>();
  const several = new Set<string>();
  for (const { printed, marker } of rows) {
    const name = foldForMatch(printed.trim());
    const known = first.get(name);
    if (known === undefined) first.set(name, marker);
    else if (known !== marker) several.add(name);
  }
  return several;
}
