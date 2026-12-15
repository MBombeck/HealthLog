/**
 * Where a Daylio export's words land (#1694): mood names on the 1-5 scale,
 * activities on mood tags, scales on custom metrics.
 *
 * Each book is loaded once per import and answers row by row. A dry run
 * walks the same decisions without writing, so the preview's "new tags" and
 * "new metrics" are exactly what the import then creates.
 */
import type { Prisma } from "@/generated/prisma/client";
import { prisma } from "@/lib/db";
import { foldLabel } from "@/lib/i18n/fold-label";
import { buildLocalisedLabelIndex } from "@/lib/i18n/localised-label-index";
import { MOOD_ENUM_BY_SCORE, MOOD_LABEL_KEYS } from "@/lib/mood/labels";
import {
  CUSTOM_CATEGORY_ID,
  decryptCustomLabel,
  encryptCustomLabel,
  mintCustomTagKey,
} from "@/lib/mood/custom-tags";
import { RecordImportRefusal } from "@/lib/import/record-import-report";
import {
  countOwnCustomTags,
  lockOwnCustomTags,
} from "@/lib/mood/custom-tag-count";
import { MAX_IMPORTED_CUSTOM_TAGS_PER_USER } from "@/lib/mood/custom-tag-limits";
import { ownValue } from "@/lib/own-key";
import { getScoreForMood } from "@/lib/validations/mood";
import { DAYLIO_MAX_ACTIVITIES } from "@/lib/validations/record-import";

import {
  DAYLIO_DEFAULT_MOODS,
  scaleUnit,
  type DaylioScale,
} from "./daylio-parse";

/** Lists in the report are bounded like the lab import's marker lists. */
const MAX_LISTED = 200;
const MAX_MOODS = 60;
/** A custom tag's label is at most 40 characters (`createCustomTagSchema`). */
const TAG_LABEL_MAX = 40;
const METRIC_NAME_MAX = 120;

/** Lists a value once, however the file spells it again. */
function push(list: string[], seen: Set<string>, value: string) {
  const key = foldLabel(value);
  if (seen.has(key)) return;
  seen.add(key);
  if (list.length < MAX_LISTED) list.push(value);
}

/** HealthLog's own five mood words in every shipped language. */
const OWN_MOOD_WORDS = buildLocalisedLabelIndex(
  Object.entries(MOOD_LABEL_KEYS).map(([level, messageKey]) => ({
    id: level,
    messageKey,
    value: getScoreForMood(level),
  })),
).index;

/** The mood names of one file and where each sits on the scale. */
export class DaylioMoodBook {
  private readonly names = new Map<
    string,
    { name: string; rows: number; score: number | null }
  >();

  constructor(private readonly assigned: Record<string, number>) {}

  private scoreFor(name: string): number | null {
    const folded = foldLabel(name);
    const explicit = ownValue(this.assigned, name);
    if (explicit !== undefined) return explicit;
    for (const [k, v] of Object.entries(this.assigned)) {
      if (foldLabel(k) === folded) return v;
    }
    return (
      ownValue(DAYLIO_DEFAULT_MOODS, folded) ??
      OWN_MOOD_WORDS.get(folded) ??
      null
    );
  }

  /** The row's mood level, or null when the name has no place yet. */
  level(name: string): (typeof MOOD_ENUM_BY_SCORE)[number] | null {
    const key = foldLabel(name);
    let seen = this.names.get(key);
    if (!seen) {
      seen = { name, rows: 0, score: this.scoreFor(name) };
      if (this.names.size < MAX_MOODS) this.names.set(key, seen);
    }
    seen.rows += 1;
    return seen.score === null ? null : MOOD_ENUM_BY_SCORE[seen.score];
  }

  report() {
    return [...this.names.values()];
  }
}

/** The label an activity is stored and matched under. */
function tagLabel(raw: string): string {
  return raw.slice(0, TAG_LABEL_MAX).trim();
}

/**
 * Daylio's default activities whose words are not a catalogue label in any
 * language but mean one active catalogue tag: word → catalogue key.
 * A word is only here when the meaning is the same, not merely near.
 */
const DAYLIO_ACTIVITY_SYNONYMS: Readonly<Record<string, string>> = {
  "eat healthy": "ate_well",
  walk: "walked",
  sport: "worked_out",
  exercise: "worked_out",
  "movies & tv": "movies",
  smoking: "nicotine",
};

/**
 * Activities → mood tag keys: the person's mapping, then their own tags, then
 * the catalogue, else a new custom tag. Every activity becomes a tag; none is
 * kept as text.
 */
export class DaylioTagBook {
  readonly matched: string[] = [];
  readonly created: string[] = [];
  private readonly listed = new Set<string>();
  private readonly byLabel = new Map<string, string>();
  private readonly mapped = new Map<string, string>();
  private readonly activities = new Map<
    string,
    { name: string; rows: number; tag: string | null }
  >();
  /** Keys of the person's own active tags, as `countOwnCustomTags` counts. */
  private ownKeys = new Set<string>();
  /** Activities the import would create a tag for (`survey`). */
  private fresh = 0;
  private pending = 0;

  private constructor(
    private readonly userId: string,
    private readonly dryRun: boolean,
  ) {}

  /**
   * `mapping` is the person's choice per activity (`daylioCsvQuerySchema`'s
   * `tags`); a key that is not one of their active tags is dropped.
   */
  static async load(
    userId: string,
    dryRun: boolean,
    mapping: Record<string, string> = {},
  ): Promise<DaylioTagBook> {
    const book = new DaylioTagBook(userId, dryRun);
    // One read for the catalogue and every own tag, so the names the book
    // matches and the count it checks the ceiling against are one snapshot.
    const all = await prisma.moodTag.findMany({
      where: {
        isActive: true,
        OR: [{ userId: null, kind: "BINARY" }, { userId }],
      },
      select: {
        key: true,
        kind: true,
        labelKey: true,
        userId: true,
        labelEncrypted: true,
      },
    });
    book.ownKeys = new Set(
      all.filter((r) => r.userId !== null).map((r) => r.key),
    );
    const rows = all.filter((r) => r.kind === "BINARY");
    const keys = new Set(rows.map((r) => r.key));
    const catalogue = buildLocalisedLabelIndex(
      rows
        .filter((r) => r.userId === null)
        .map((r) => ({ id: r.key, messageKey: r.labelKey, value: r.key })),
    ).index;
    for (const [label, key] of catalogue) book.byLabel.set(label, key);
    for (const [word, key] of Object.entries(DAYLIO_ACTIVITY_SYNONYMS)) {
      const folded = foldLabel(word);
      if (keys.has(key) && !book.byLabel.has(folded)) {
        book.byLabel.set(folded, key);
      }
    }
    // The person's own tags win over a catalogue tag of the same name.
    for (const r of rows) {
      if (r.userId === null) continue;
      const label = decryptCustomLabel(r.labelEncrypted);
      if (label) book.byLabel.set(foldLabel(label), r.key);
    }
    for (const [activity, key] of Object.entries(mapping)) {
      const folded = foldLabel(tagLabel(activity));
      if (folded && keys.has(key)) book.mapped.set(folded, key);
    }
    return book;
  }

  /**
   * Reads the activities of every row the import would write, before the
   * first one is written: lists each activity with the tag it meets unmapped,
   * and counts the ones that meet none and are not mapped.
   */
  survey(rows: Iterable<string[]>): void {
    const fresh = new Set<string>();
    for (const activities of rows) {
      const inRow = new Set<string>();
      for (const raw of activities) {
        const label = tagLabel(raw);
        const folded = foldLabel(label);
        if (!folded || inRow.has(folded)) continue;
        inRow.add(folded);
        const tag = this.byLabel.get(folded) ?? null;
        const seen = this.activities.get(folded);
        if (seen) seen.rows += 1;
        else if (this.activities.size < DAYLIO_MAX_ACTIVITIES) {
          this.activities.set(folded, { name: label, rows: 1, tag });
        }
        if (tag === null && !this.mapped.has(folded)) fresh.add(folded);
      }
    }
    this.fresh = fresh.size;
  }

  /** The new tags the import would make, and the room under the ceiling. */
  ceiling(): { fresh: number; room: number } {
    return {
      fresh: this.fresh,
      room: Math.max(0, MAX_IMPORTED_CUSTOM_TAGS_PER_USER - this.ownKeys.size),
    };
  }

  /**
   * Throws when the new tags would take the person past the import ceiling.
   * A writing import calls it after `survey`, so a file that does not fit
   * writes nothing; a check reports `ceiling()` instead, so the activities
   * can still be mapped onto existing tags.
   */
  assertRoom(): void {
    const { fresh, room } = this.ceiling();
    if (fresh > room) {
      throw new RecordImportRefusal("import.daylio.too_many_tags");
    }
  }

  report() {
    return [...this.activities.values()];
  }

  /** Tag keys for the activities, creating the ones that are missing. */
  async resolve(activities: string[]): Promise<string[]> {
    const keys: string[] = [];
    for (const raw of activities) {
      const label = tagLabel(raw);
      const folded = foldLabel(label);
      if (!folded) continue;
      const known = this.mapped.get(folded) ?? this.byLabel.get(folded);
      if (known) {
        push(this.matched, this.listed, label);
        if (!keys.includes(known)) keys.push(known);
        continue;
      }
      const key = this.dryRun
        ? `pending:${(this.pending += 1)}`
        : await this.create(label);
      this.byLabel.set(folded, key);
      push(this.created, this.listed, label);
      if (!keys.includes(key)) keys.push(key);
    }
    return keys.filter((k) => !k.startsWith("pending:"));
  }

  /**
   * Creates the tag under the person's custom-tag lock. When another write
   * changed the person's tags since the book last looked (a second import at
   * the same time), a tag of the same name made there is used instead, and
   * the ceiling is checked against the count as it is now.
   */
  private async create(label: string): Promise<string> {
    return prisma.$transaction(async (tx) => {
      await lockOwnCustomTags(this.userId, tx);
      const held = await countOwnCustomTags(this.userId, tx);
      if (held !== this.ownKeys.size) {
        const twin = await this.adoptForeignWrites(label, tx);
        if (twin) return twin;
      }
      if (this.ownKeys.size >= MAX_IMPORTED_CUSTOM_TAGS_PER_USER) {
        throw new RecordImportRefusal("import.daylio.too_many_tags");
      }
      const key = mintCustomTagKey();
      await tx.moodTag.create({
        data: {
          categoryId: CUSTOM_CATEGORY_ID,
          key,
          labelKey: key,
          labelEncrypted: encryptCustomLabel(label),
          icon: null,
          kind: "BINARY",
          sortOrder: this.ownKeys.size,
          userId: this.userId,
        },
        select: { id: true },
      });
      this.ownKeys.add(key);
      return key;
    });
  }

  /**
   * Re-reads the person's tags and learns the names of the binary ones this
   * book did not know, so a later activity of the same name lands on them
   * too; returns the key of the one named `label`, if there is one.
   */
  private async adoptForeignWrites(
    label: string,
    tx: Prisma.TransactionClient,
  ): Promise<string | null> {
    const rows = await tx.moodTag.findMany({
      where: { userId: this.userId, isActive: true },
      select: { key: true, kind: true, labelEncrypted: true },
    });
    let twin: string | null = null;
    const folded = foldLabel(label);
    for (const r of rows) {
      if (this.ownKeys.has(r.key) || r.kind !== "BINARY") continue;
      const name = foldLabel(decryptCustomLabel(r.labelEncrypted) ?? "");
      if (!name) continue;
      this.byLabel.set(name, r.key);
      if (name === folded) twin = r.key;
    }
    this.ownKeys = new Set(rows.map((r) => r.key));
    return twin;
  }
}

interface MetricRow {
  id: string;
  name: string;
  unit: string;
  deleted: boolean;
}

/** Scales → custom metrics, matched by name; a deleted one comes back. */
export class DaylioMetricBook {
  readonly matched: string[] = [];
  readonly created: string[] = [];
  private readonly listed = new Set<string>();
  private readonly byName = new Map<string, MetricRow>();

  private constructor(
    private readonly userId: string,
    private readonly dryRun: boolean,
  ) {}

  static async load(
    userId: string,
    dryRun: boolean,
  ): Promise<DaylioMetricBook> {
    const book = new DaylioMetricBook(userId, dryRun);
    const rows = await prisma.customMetric.findMany({
      where: { userId },
      select: { id: true, name: true, unit: true, deletedAt: true },
      orderBy: { createdAt: "asc" },
    });
    for (const r of rows) {
      const key = foldLabel(r.name);
      const held = book.byName.get(key);
      // A live metric wins over a deleted one of the same name.
      if (held && !held.deleted) continue;
      book.byName.set(key, {
        id: r.id,
        name: r.name,
        unit: r.unit,
        deleted: r.deletedAt !== null,
      });
    }
    return book;
  }

  /**
   * The metric a scale reading lands on: one metric per scale name, whatever
   * the step. `null` when that metric counts on another range (`/5` where
   * the file says `/10`, or a rating where it holds plain numbers).
   */
  async resolve(
    scale: DaylioScale,
  ): Promise<{ id: string; unit: string } | null> {
    const unit = scaleUnit(scale);
    const name = scale.name.slice(0, METRIC_NAME_MAX).trim();
    const key = foldLabel(name);
    const held = this.byName.get(key);
    if (held) {
      const heldRating = /^\/\d+$/.test(held.unit);
      if ((heldRating || scale.kind === "rating") && held.unit !== unit) {
        return null;
      }
      if (held.deleted && !this.dryRun) {
        await prisma.customMetric.update({
          where: { id: held.id },
          data: { deletedAt: null },
        });
      }
      held.deleted = false;
      push(this.matched, this.listed, held.name);
      return { id: held.id, unit: held.unit };
    }
    const id = this.dryRun
      ? `pending:${this.byName.size}`
      : (
          await prisma.customMetric.create({
            data: { userId: this.userId, name, unit },
            select: { id: true },
          })
        ).id;
    this.byName.set(key, { id, name, unit, deleted: false });
    push(this.created, this.listed, name);
    return { id, unit };
  }
}
