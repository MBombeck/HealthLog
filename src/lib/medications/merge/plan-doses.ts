/**
 * Where each recorded dose of an Apple Health medication goes when the person
 * says it is one they already track (#2247). Pure: the preview counts what
 * this answers, and the merge writes exactly that.
 *
 * Which two records are one dose is not decided here. A take within five
 * minutes of one recorded in HealthLog is that dose
 * (`UNSCHEDULED_SAME_DOSE_MS`), a take is bound to its slot the way a synced
 * one is (`bindTake`), a slot held by another dose keeps it and this one is
 * recorded beside it (`extra-dose.ts`), and what a second record does to the
 * row on a slot is `decideDose` (`dose-rule.ts`).
 */
import type { MedicationIntakeEvent } from "@/generated/prisma/client";
import { decideDose } from "@/lib/medications/scheduling/dose-rule";
import {
  anotherDoseThan,
  UNSCHEDULED_SAME_DOSE_MS,
} from "@/lib/medications/scheduling/extra-dose";
import {
  holdsAnswer,
  holdsTake,
} from "@/lib/medications/scheduling/holds-take";

export type DoseRow = MedicationIntakeEvent;

export interface TakeBinding {
  slot: Date | null;
  attributionSource: "AUTO" | "USER_PIN";
}

/** The slots of the medication the doses move to. */
export interface SlotBinder {
  bindTake: (takenAt: Date, scheduledFor: Date) => TakeBinding;
  bindSkip: (scheduledFor: Date) => Date | null;
}

export type DosePlan =
  | {
      kind: "moved";
      row: DoseRow;
      scheduledFor: Date;
      takenAt: Date | null;
      attributionSource: "AUTO" | "USER_PIN";
      /** The row on the slot that this dose takes the place of. */
      replaces: DoseRow | null;
    }
  | {
      kind: "joined";
      row: DoseRow;
      onto: DoseRow;
      /** Whether the Apple Health id joins the row that has the dose. */
      attach: boolean;
    };

/** A take or skip somebody recorded, or a take recorded automatically. */
export function isRecordedDose(row: DoseRow): boolean {
  return row.takenAt !== null || (row.skipped && !row.autoMissed);
}

const timeOf = (row: DoseRow) => (row.takenAt ?? row.scheduledFor).getTime();

/** What the other medication holds, as the plan goes along. */
class Held {
  /** One live row per instant; `null` for an instant this plan has filled. */
  private readonly at = new Map<number, DoseRow | null>();
  private readonly takes: DoseRow[];
  /** Rows that already stand for one of the doses. */
  private readonly matched = new Set<string>();

  constructor(rows: readonly DoseRow[]) {
    for (const row of rows) this.at.set(row.scheduledFor.getTime(), row);
    this.takes = rows.filter((r) => holdsTake(r) && r.externalId === null);
  }

  /** The row there, `null` for one of this plan, undefined for none. */
  on(slot: Date): DoseRow | null | undefined {
    return this.at.get(slot.getTime());
  }

  fill(slot: Date): void {
    this.at.set(slot.getTime(), null);
  }

  match(row: DoseRow): void {
    this.matched.add(row.id);
  }

  isMatched(row: DoseRow): boolean {
    return this.matched.has(row.id);
  }

  /** The nearest take recorded in HealthLog that is this dose. */
  sameTake(takenAt: Date): DoseRow | null {
    let best: DoseRow | null = null;
    let bestGap = UNSCHEDULED_SAME_DOSE_MS;
    for (const take of this.takes) {
      const gap = Math.abs(take.takenAt!.getTime() - takenAt.getTime());
      if (gap > bestGap || this.matched.has(take.id)) continue;
      if (best && gap === bestGap) continue;
      best = take;
      bestGap = gap;
    }
    return best;
  }

  /** How many milliseconds later the first free instant is. */
  shiftToFree(instant: Date): number {
    let shift = 0;
    while (this.at.has(instant.getTime() + shift)) shift += 1;
    return shift;
  }
}

function standalone(row: DoseRow, held: Held): DosePlan {
  const at = row.takenAt ?? row.scheduledFor;
  const instant = new Date(at.getTime() + held.shiftToFree(at));
  held.fill(instant);
  return {
    kind: "moved",
    row,
    scheduledFor: instant,
    // An unscheduled take is marked by both columns being one instant.
    takenAt: row.takenAt === null ? null : instant,
    attributionSource: "AUTO",
    replaces: null,
  };
}

function ontoSlot(
  row: DoseRow,
  slot: Date,
  attributionSource: "AUTO" | "USER_PIN",
  replaces: DoseRow | null,
  held: Held,
): DosePlan {
  held.fill(slot);
  return {
    kind: "moved",
    row,
    scheduledFor: slot,
    takenAt: row.takenAt,
    attributionSource,
    replaces,
  };
}

function join(row: DoseRow, onto: DoseRow, held: Held): DosePlan {
  const attach =
    row.externalId !== null &&
    onto.externalId === null &&
    row.takenAt !== null &&
    holdsTake(onto) &&
    !held.isMatched(onto);
  held.match(onto);
  return { kind: "joined", row, onto, attach };
}

function planTake(
  row: DoseRow,
  takenAt: Date,
  binder: SlotBinder,
  held: Held,
  userTz: string,
): DosePlan {
  const same = held.sameTake(takenAt);
  if (same) return join(row, same, held);

  const { slot, attributionSource } = binder.bindTake(
    takenAt,
    row.scheduledFor,
  );
  if (slot === null) return standalone(row, held);
  const there = held.on(slot);
  if (there === undefined) {
    return ontoSlot(row, slot, attributionSource, null, held);
  }
  // Another dose of this medication went there first. They were two doses
  // before the merge, so they stay two.
  if (there === null || held.isMatched(there)) return standalone(row, held);
  // An automatic record never takes the place of one a person made.
  if (row.autoRecorded) {
    return holdsAnswer(there) || there.takenAt !== null
      ? join(row, there, held)
      : ontoSlot(row, slot, attributionSource, there, held);
  }
  const another = anotherDoseThan({
    canonicalSlot: slot,
    takenAt,
    externalId: row.externalId ?? row.id,
    scheduledFor: row.scheduledFor,
    userTz,
  });
  if (holdsTake(there)) {
    return another(there) ? standalone(row, held) : join(row, there, held);
  }
  return decideDose(there, { outcome: "taken", fromAppleHealth: true }) ===
    "apply"
    ? ontoSlot(row, slot, attributionSource, there, held)
    : join(row, there, held);
}

function planSkip(row: DoseRow, binder: SlotBinder, held: Held): DosePlan {
  const slot = binder.bindSkip(row.scheduledFor);
  if (slot === null) return standalone(row, held);
  const there = held.on(slot);
  if (there === undefined) return ontoSlot(row, slot, "AUTO", null, held);
  if (there === null) return standalone(row, held);
  return holdsAnswer(there) || there.takenAt !== null
    ? join(row, there, held)
    : ontoSlot(row, slot, "AUTO", there, held);
}

/** The plan of every recorded dose, oldest first. */
export function planDoses(input: {
  /** Live rows of the Apple Health medication. */
  from: readonly DoseRow[];
  /** Live rows of the medication they go to. */
  onto: readonly DoseRow[];
  binder: SlotBinder;
  userTz: string;
}): DosePlan[] {
  const held = new Held(input.onto);
  return input.from
    .filter(isRecordedDose)
    .sort((a, b) => timeOf(a) - timeOf(b) || (a.id < b.id ? -1 : 1))
    .map((row) =>
      row.takenAt !== null && !row.skipped
        ? planTake(row, row.takenAt, input.binder, held, input.userTz)
        : planSkip(row, input.binder, held),
    );
}
