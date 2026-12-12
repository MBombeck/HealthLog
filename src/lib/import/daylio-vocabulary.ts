/**
 * Where a Daylio export's words land (#1694): mood names on the 1-5 scale,
 * activities on mood tags, scales on custom metrics.
 *
 * Each book is loaded once per import and answers row by row. A dry run
 * walks the same decisions without writing, so the preview's "new tags" and
 * "new metrics" are exactly what the import then creates.
 */
import { prisma } from "@/lib/db";
import { foldLabel } from "@/lib/i18n/fold-label";
import { buildLocalisedLabelIndex } from "@/lib/i18n/localised-label-index";
import { MOOD_ENUM_BY_SCORE, MOOD_LABEL_KEYS } from "@/lib/mood/labels";
import {
  CUSTOM_CATEGORY_ID,
  MAX_CUSTOM_TAGS_PER_USER,
  decryptCustomLabel,
  encryptCustomLabel,
  mintCustomTagKey,
} from "@/lib/mood/custom-tags";
import { ownValue } from "@/lib/own-key";
import { getScoreForMood } from "@/lib/validations/mood";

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

function push(list: string[], seen: Set<string>, value: string) {
  if (seen.has(value)) return;
  seen.add(value);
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

/** Activities → mood tag keys: the person's own tags, then the catalogue. */
export class DaylioTagBook {
  readonly matched: string[] = [];
  readonly created: string[] = [];
  readonly overLimit: string[] = [];
  private readonly listed = new Set<string>();
  private readonly byLabel = new Map<string, string>();
  private customCount = 0;
  private pending = 0;

  private constructor(
    private readonly userId: string,
    private readonly dryRun: boolean,
  ) {}

  static async load(userId: string, dryRun: boolean): Promise<DaylioTagBook> {
    const book = new DaylioTagBook(userId, dryRun);
    const rows = await prisma.moodTag.findMany({
      where: {
        isActive: true,
        kind: "BINARY",
        OR: [{ userId: null }, { userId }],
      },
      select: { key: true, labelKey: true, userId: true, labelEncrypted: true },
    });
    const catalogue = buildLocalisedLabelIndex(
      rows
        .filter((r) => r.userId === null)
        .map((r) => ({ id: r.key, messageKey: r.labelKey, value: r.key })),
    ).index;
    for (const [label, key] of catalogue) book.byLabel.set(label, key);
    // The person's own tags win over a catalogue tag of the same name.
    for (const r of rows) {
      if (r.userId === null) continue;
      book.customCount += 1;
      const label = decryptCustomLabel(r.labelEncrypted);
      if (label) book.byLabel.set(foldLabel(label), r.key);
    }
    return book;
  }

  /** Tag keys for the activities, and those kept as text past the limit. */
  async resolve(
    activities: string[],
  ): Promise<{ keys: string[]; text: string[] }> {
    const keys: string[] = [];
    const text: string[] = [];
    for (const raw of activities) {
      const label = raw.slice(0, TAG_LABEL_MAX).trim();
      const folded = foldLabel(label);
      const known = this.byLabel.get(folded);
      if (known) {
        push(this.matched, this.listed, label);
        keys.push(known);
        continue;
      }
      if (this.customCount >= MAX_CUSTOM_TAGS_PER_USER) {
        push(this.overLimit, this.listed, label);
        text.push(label);
        continue;
      }
      const key = this.dryRun
        ? `pending:${(this.pending += 1)}`
        : await this.create(label);
      this.customCount += 1;
      this.byLabel.set(folded, key);
      push(this.created, this.listed, label);
      keys.push(key);
    }
    return { keys: keys.filter((k) => !k.startsWith("pending:")), text };
  }

  private async create(label: string): Promise<string> {
    const key = mintCustomTagKey();
    await prisma.moodTag.create({
      data: {
        categoryId: CUSTOM_CATEGORY_ID,
        key,
        labelKey: key,
        labelEncrypted: encryptCustomLabel(label),
        icon: null,
        kind: "BINARY",
        sortOrder: this.customCount,
        userId: this.userId,
      },
      select: { id: true },
    });
    return key;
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
   * The metric a scale reading lands on, or `null` when that metric counts
   * on another scale (`/5` where the file says `/10`).
   */
  async resolve(
    scale: DaylioScale,
  ): Promise<{ id: string; unit: string } | null> {
    const unit = scaleUnit(scale.max);
    const name = scale.name.slice(0, METRIC_NAME_MAX).trim();
    const key = foldLabel(name);
    const held = this.byName.get(key);
    if (held) {
      if (/^\/\d+$/.test(held.unit) && held.unit !== unit) return null;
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
