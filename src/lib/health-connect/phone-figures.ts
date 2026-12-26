/**
 * One account, several Android phones: whose figure stands.
 *
 * Every phone sends its own total for a day under the same id, so the last
 * one to sync used to win, and a day of 9,000 steps read 300 once the spare
 * phone woke up. The one rule:
 *
 *   - A day's figure is the largest any phone counted for it. Steps, energy,
 *     distance, floors, pushes and water overlap between phones (the same
 *     watch, the same apps), so they are never added up; nor is screen time.
 *   - A phone's newer figure replaces its own older one, up or down, and its 0
 *     clears its own only. An app that says what it last sent (`replaces`)
 *     lowers its figure only by naming it (`day-total-replaces.ts`): a health
 *     store that is half filled again must not take back what the same phone
 *     counted whole. It is compared with this phone's figure, not with the one
 *     shown, which may be another phone's.
 *   - An hourly mean has no larger or smaller: with another phone on the
 *     account an hour that is stored stays (`phone-rows.ts`).
 *
 * What is another phone is one question with one answer, {@link otherPhones}:
 * the app installed again on the same phone comes as a new device, and is the
 * same phone. Its figures replace the earlier install's.
 *
 * What each phone counted stays in `HealthConnectPhoneFigure`, also after the
 * phone is removed, as every reading it sent does. A stored total no phone is
 * known for (an export import, a restored backup) is nobody's, and a phone
 * replaces it, by naming it where its app sends `replaces`.
 *
 * Reading the figures, deciding and writing them, and writing the day's row
 * belong to one transaction under the account's measurement lock
 * (`underMeasurementLock`): "Delete all data" empties this table under it, and
 * a refused figure must leave no trace here, one the database does not take
 * for the day's row included. So the figures are written last
 * ({@link SettledFigures.keep}).
 */
import type { Prisma, PrismaClient } from "@/generated/prisma/client";
import { HC_DEVICE_BUNDLE_ID } from "@/lib/health-connect/pairing";
import { withJobLock } from "@/lib/jobs/job-lock";
import { computedLater } from "@/lib/measurements/computed-at";
import { valuesMatch } from "@/lib/measurements/cross-source-merge";
import {
  dayTotalRefusal,
  isLowerThanStored,
  LOWER_THAN_STORED_REASON,
  type DayTotalRefusal,
  type ReplacedTotal,
} from "@/lib/measurements/day-total-replaces";

/** The phone a batch came from. */
export interface SendingPhone {
  deviceId: string;
  /** Manufacturer and model as the phone named itself at pairing. */
  model: string | null;
  /** When it was paired (`Device.createdAt`). */
  pairedAt: Date;
}

export interface PhoneFigure {
  slot: string;
  value: number;
  computedAt?: Date;
  /** What this phone says it last sent for the slot, in the stored unit. */
  replaces?: ReplacedTotal;
}

/** What the slot shows, whoever counted it. */
export interface ShownFigure {
  total: number;
  computedAt: Date | null;
  /** False for a figure that was taken back or deleted. */
  live: boolean;
}

export interface SettledFigure {
  /** Why the figure is not taken; nothing of it is kept then. */
  refusal: DayTotalRefusal | null;
  /** The slot's largest figure over every phone. */
  value: number;
  /** The newest computation behind the slot, for the stored row's own check. */
  computedAt?: Date;
  /** The largest figure of the others; null when no other holds one. */
  others: number | null;
}

export interface SettledFigures {
  /** One per entry, in order. */
  figures: SettledFigure[];
  /**
   * Keep what the phone counted, for every slot but those whose row the
   * database refused. Call it once the rows are written.
   */
  keep(unwritable: ReadonlySet<string>): Promise<void>;
}

/**
 * The account's devices that are another phone than this one: of another
 * model, or of the same model and heard from after this one was paired. An
 * earlier install of the app on this phone went quiet before that.
 */
export async function otherPhones(
  prisma: Pick<PrismaClient, "device">,
  userId: string,
  phone: SendingPhone,
): Promise<string[]> {
  const devices = await prisma.device.findMany({
    where: {
      userId,
      bundleId: HC_DEVICE_BUNDLE_ID,
      id: { not: phone.deviceId },
    },
    select: { id: true, model: true, lastSeen: true },
  });
  return devices
    .filter((d) => d.model !== phone.model || d.lastSeen >= phone.pairedAt)
    .map((d) => d.id);
}

/** How long a phone's batch waits for the other's before it is sent again. */
const TURN_WAIT_MS = 30_000;

/**
 * Run the write of a phone's aggregates while no other phone of the account
 * writes its own, so a batch's hours and days all meet the other phone's as a
 * whole. Each total is settled under the account's lock besides. Fails the
 * batch when the other one holds on for too long; the phone sends it again.
 */
export async function inPhoneTurn<T>(
  prisma: Pick<PrismaClient, "device">,
  userId: string,
  phone: SendingPhone,
  write: () => Promise<T>,
): Promise<T> {
  const beside = await prisma.device.findFirst({
    where: {
      userId,
      bundleId: HC_DEVICE_BUNDLE_ID,
      id: { not: phone.deviceId },
    },
    select: { id: true },
  });
  if (!beside) return write();
  const turn = await withJobLock(
    `health-connect-phones:${userId}`,
    write,
    undefined,
    { waitMs: TURN_WAIT_MS, pollMs: 200 },
  );
  if (!turn.ran) throw new Error("Another phone of the account is writing");
  return turn.result;
}

interface FigureRow {
  slot: string;
  device_id: string;
  model: string | null;
  amount: number;
  computed_at: Date | null;
}

/** One slot while a batch's figures are settled, in the order they came. */
interface SlotState {
  own: { total: number; computedAt: Date | null } | null;
  others: number | null;
  othersAt: Date | null;
  shown: ShownFigure | undefined;
  /** This phone's figure changed and is owed a write. */
  taken: boolean;
}

/**
 * Answer, per entry, what the slot reads with what `phone` counted, or why the
 * figure is not taken; `keep` then stores the figures. The caller has already left out what the server
 * does not take: a figure out of range or excluded by the person is not kept
 * here either. `shown` is what each slot shows, for a figure that is nobody's.
 * Runs in the caller's transaction, under the account's measurement lock.
 */
export async function settlePhoneFigures(
  tx: Prisma.TransactionClient,
  userId: string,
  phone: SendingPhone,
  figure: string,
  sent: readonly PhoneFigure[],
  shown: ReadonlyMap<string, ShownFigure> = new Map(),
): Promise<SettledFigures> {
  if (sent.length === 0) return { figures: [], keep: async () => {} };
  const slots = [...new Set(sent.map((s) => s.slot))];
  const others = await otherPhones(tx, userId, phone);
  const rows = await tx.$queryRawUnsafe<FigureRow[]>(
    `SELECT "slot", "device_id", "model", "amount", "computed_at"
       FROM "health_connect_phone_figures"
      WHERE "user_id" = $1 AND "figure" = $2 AND "slot" = ANY($3::text[])
      ORDER BY "computed_at" DESC NULLS LAST, "amount" DESC`,
    userId,
    figure,
    slots,
  );
  // An earlier install of the app on this phone, its device gone or not, is
  // this phone too.
  const mine = (row: FigureRow) =>
    row.device_id === phone.deviceId ||
    (row.model === phone.model && !others.includes(row.device_id));
  const states = new Map<string, SlotState>();
  for (const slot of slots) {
    const held = rows.filter((row) => row.slot === slot);
    const own =
      held.find((row) => row.device_id === phone.deviceId) ?? held.find(mine);
    const rest = held.filter((row) => !mine(row));
    states.set(slot, {
      own: own ? { total: own.amount, computedAt: own.computed_at } : null,
      others: rest.length ? Math.max(...rest.map((row) => row.amount)) : null,
      othersAt: latest(rest.map((row) => row.computed_at)),
      shown: shown.get(slot),
      taken: false,
    });
  }
  const refusals = sent.map((entry) => {
    const state = states.get(entry.slot)!;
    const refusal = refusalOf(state, entry);
    if (!refusal) {
      state.own = {
        total: entry.value,
        // A figure sent without a time leaves the last one standing.
        computedAt: entry.computedAt ?? state.own?.computedAt ?? null,
      };
      state.taken = true;
    }
    return refusal;
  });
  const figures = sent.map((entry, i): SettledFigure => {
    const { own, others: rest, othersAt } = states.get(entry.slot)!;
    const computedAt = latest([own?.computedAt ?? null, othersAt]);
    return {
      // An earlier figure of the slot in the same batch is stale beside the
      // later one.
      refusal:
        refusals[i] ??
        (computedLater(own?.computedAt, entry.computedAt) ? "stale" : null),
      value: Math.max(own?.total ?? entry.value, rest ?? -Infinity),
      ...(computedAt && { computedAt }),
      others: rest,
    };
  });
  return {
    figures,
    keep: (unwritable) => {
      for (const slot of unwritable) states.delete(slot);
      return keepPhoneFigures(tx, userId, phone, figure, states, others);
    },
  };
}

function latest(times: ReadonlyArray<Date | null>): Date | null {
  return times.reduce<Date | null>(
    (max, at) => (at && (!max || at > max) ? at : max),
    null,
  );
}

/**
 * Why a phone's figure is not taken. A phone lowers its own figure only by
 * naming it. What the slot shows from another phone is no reason: this one's
 * smaller figure is kept beside it, for the day that one is taken back. Only a
 * total no phone is known for stands against a phone, which has to name it.
 */
function refusalOf(
  { own, others, shown }: SlotState,
  sent: PhoneFigure,
): DayTotalRefusal | null {
  if (own) {
    const refusal = dayTotalRefusal(own, { ...sent, total: sent.value });
    if (refusal) return refusal;
  }
  if (!shown) return null;
  if (!shown.live) {
    // Whoever emptied the day has a figure of 0, with a time of its own.
    const counted = own !== null || others !== null;
    return !counted && computedLater(shown.computedAt, sent.computedAt)
      ? "stale"
      : null;
  }
  const counted = [own?.total, others].some(
    (total) =>
      total != null &&
      (total >= shown.total || valuesMatch(total, shown.total)),
  );
  if (counted) return null;
  if (computedLater(shown.computedAt, sent.computedAt)) return "stale";
  const reads = Math.max(sent.value, others ?? -Infinity);
  return isLowerThanStored(shown.total, reads, sent.replaces)
    ? LOWER_THAN_STORED_REASON
    : null;
}

/** Write the figures taken, and drop what an earlier install counted for them. */
async function keepPhoneFigures(
  tx: Prisma.TransactionClient,
  userId: string,
  phone: SendingPhone,
  figure: string,
  states: ReadonlyMap<string, SlotState>,
  others: readonly string[],
): Promise<void> {
  const taken = [...states].filter(([, state]) => state.taken);
  if (taken.length === 0) return;
  const slots = taken.map(([slot]) => slot);
  await tx.$executeRawUnsafe(
    `DELETE FROM "health_connect_phone_figures"
      WHERE "user_id" = $1 AND "figure" = $2 AND "slot" = ANY($3::text[])
        AND "device_id" <> $4 AND "model" IS NOT DISTINCT FROM $5
        AND NOT ("device_id" = ANY($6::text[]))`,
    userId,
    figure,
    slots,
    phone.deviceId,
    phone.model,
    others,
  );
  await tx.$executeRawUnsafe(
    `INSERT INTO "health_connect_phone_figures"
            ("user_id", "figure", "slot", "device_id", "model", "amount", "computed_at")
     SELECT $1, $2, u.slot, $3, $4, u.amount, u.computed_at::timestamp(3)
       FROM unnest($5::text[], $6::float8[], $7::text[])
            AS u(slot, amount, computed_at)
     ON CONFLICT ("user_id", "figure", "slot", "device_id") DO UPDATE
        SET "amount" = EXCLUDED."amount",
            "computed_at" = EXCLUDED."computed_at"`,
    userId,
    figure,
    phone.deviceId,
    phone.model,
    slots,
    taken.map(([, state]) => state.own!.total),
    // As UTC wall time, the way Prisma stores a DateTime.
    taken.map(
      ([, state]) =>
        state.own!.computedAt?.toISOString().replace("Z", "") ?? null,
    ),
  );
}
