/**
 * One account, several Android phones: whose figure stands.
 *
 * Every phone sends its own total for a day under the same id, so the last
 * one to sync used to win, and a day of 9,000 steps read 300 once the spare
 * phone woke up. The one rule:
 *
 *   - A day's figure is the largest any phone counted for it. Steps, energy,
 *     distance, floors, pushes and water overlap between phones (the same
 *     watch, the same apps), so they are never added up; nor is screen time,
 *     because a phone installed again sends its last week as a new phone and
 *     adding would count it twice.
 *   - A phone's newer figure always replaces its own older one, up or down,
 *     and its 0 clears its own only.
 *   - A stored figure last written before this phone was paired is not this
 *     phone's, so it stands like another phone's: a phone paired today does
 *     not rewrite last year with what little it knows of it.
 *   - An hourly mean has no larger or smaller: the first phone to send an
 *     hour keeps it.
 *
 * What each phone counted stays in `HealthConnectPhoneFigure`, also after the
 * phone is removed, as every reading it sent does.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { HC_DEVICE_BUNDLE_ID } from "@/lib/health-connect/pairing";

/** The phone a batch came from. */
export interface SendingPhone {
  deviceId: string;
  /** When it was paired (`Device.createdAt`). */
  pairedAt: Date;
}

export interface PhoneFigure {
  slot: string;
  value: number;
  computedAt?: Date;
}

/** The figure stored for a slot now, whoever wrote it. */
export interface StoredFigure {
  value: number;
  updatedAt: Date;
}

export interface SettledFigure {
  /** The slot's largest figure over every phone. */
  value: number;
  /** The newest computation behind the slot, for the stored row's own check. */
  computedAt?: Date;
  /** This phone sent a later figure for the slot before. */
  stale: boolean;
  /** The largest figure of the others; null when no other holds one. */
  others: number | null;
}

type Db = Pick<PrismaClient, "$executeRawUnsafe" | "$queryRawUnsafe">;

/** The last of a phone's figures per slot: the newest computed, else the later. */
function lastPerSlot(figures: readonly PhoneFigure[]): PhoneFigure[] {
  const last = new Map<string, PhoneFigure>();
  for (const figure of figures) {
    const held = last.get(figure.slot);
    if (
      held?.computedAt &&
      figure.computedAt &&
      held.computedAt > figure.computedAt
    ) {
      continue;
    }
    last.set(figure.slot, figure);
  }
  return [...last.values()];
}

/**
 * Keep what `phone` counted and answer, per entry, what the slot reads now.
 * `stored` is the shown figure per slot. The caller has already left out what
 * the server does not take: a refused or excluded figure is not kept here
 * either.
 */
export async function settlePhoneFigures(
  db: Db,
  userId: string,
  phone: SendingPhone,
  figure: string,
  sent: readonly PhoneFigure[],
  stored: ReadonlyMap<string, StoredFigure>,
): Promise<SettledFigure[]> {
  if (sent.length === 0) return [];
  await keepPhoneFigures(db, userId, phone, figure, sent);
  const rows = await db.$queryRawUnsafe<
    Array<{
      slot: string;
      device_id: string;
      amount: number;
      computed_at: Date | null;
    }>
  >(
    `SELECT "slot", "device_id", "amount", "computed_at"
       FROM "health_connect_phone_figures"
      WHERE "user_id" = $1 AND "figure" = $2 AND "slot" = ANY($3::text[])`,
    userId,
    figure,
    [...new Set(sent.map((s) => s.slot))],
  );
  const bySlot = new Map<string, typeof rows>();
  for (const row of rows) {
    bySlot.set(row.slot, [...(bySlot.get(row.slot) ?? []), row]);
  }
  return sent.map((entry) => {
    const held = bySlot.get(entry.slot) ?? [];
    const own = held.find((row) => row.device_id === phone.deviceId);
    const others = held
      .filter((row) => row.device_id !== phone.deviceId)
      .map((row) => row.amount);
    const shown = stored.get(entry.slot);
    if (shown && writtenBeforePairing(shown, phone)) others.push(shown.value);
    const times = held.flatMap((row) =>
      row.computed_at ? [row.computed_at.getTime()] : [],
    );
    return {
      value: Math.max(own?.amount ?? entry.value, ...others),
      ...(times.length > 0 && { computedAt: new Date(Math.max(...times)) }),
      stale:
        entry.computedAt !== undefined &&
        own?.computed_at != null &&
        own.computed_at > entry.computedAt,
      others: others.length > 0 ? Math.max(...others) : null,
    };
  });
}

/** Whether a stored figure cannot be this phone's. */
export function writtenBeforePairing(
  stored: Pick<StoredFigure, "updatedAt">,
  phone: Pick<SendingPhone, "pairedAt">,
): boolean {
  return stored.updatedAt < phone.pairedAt;
}

/** One statement for the whole set; an older computation changes nothing. */
export async function keepPhoneFigures(
  db: Pick<Db, "$executeRawUnsafe">,
  userId: string,
  phone: Pick<SendingPhone, "deviceId">,
  figure: string,
  sent: readonly PhoneFigure[],
): Promise<void> {
  const figures = lastPerSlot(sent);
  if (figures.length === 0) return;
  await db.$executeRawUnsafe(
    `INSERT INTO "health_connect_phone_figures" AS f
            ("user_id", "figure", "slot", "device_id", "amount", "computed_at")
     SELECT $1, $2, u.slot, $3, u.amount, u.computed_at::timestamp(3)
       FROM unnest($4::text[], $5::float8[], $6::text[])
            AS u(slot, amount, computed_at)
     ON CONFLICT ("user_id", "figure", "slot", "device_id") DO UPDATE
        SET "amount" = EXCLUDED."amount",
            "computed_at" = COALESCE(EXCLUDED."computed_at", f."computed_at")
      WHERE f."computed_at" IS NULL
         OR EXCLUDED."computed_at" IS NULL
         OR f."computed_at" <= EXCLUDED."computed_at"`,
    userId,
    figure,
    phone.deviceId,
    figures.map((f) => f.slot),
    figures.map((f) => f.value),
    // As UTC wall time, the way Prisma stores a DateTime.
    figures.map((f) => f.computedAt?.toISOString().replace("Z", "") ?? null),
  );
}

/** Of `slots`, the ones another phone of the account already answered. */
export async function slotsOfOtherPhones(
  db: Pick<Db, "$queryRawUnsafe">,
  userId: string,
  phone: Pick<SendingPhone, "deviceId">,
  figure: string,
  slots: readonly string[],
): Promise<Set<string>> {
  if (slots.length === 0) return new Set();
  const rows = await db.$queryRawUnsafe<Array<{ slot: string }>>(
    `SELECT DISTINCT "slot" FROM "health_connect_phone_figures"
      WHERE "user_id" = $1 AND "figure" = $2
        AND "slot" = ANY($3::text[]) AND "device_id" <> $4`,
    userId,
    figure,
    [...slots],
    phone.deviceId,
  );
  return new Set(rows.map((row) => row.slot));
}

/** Whether the account has a phone paired beside this one. */
export async function hasOtherPhone(
  prisma: Pick<PrismaClient, "device">,
  userId: string,
  phone: Pick<SendingPhone, "deviceId">,
): Promise<boolean> {
  const other = await prisma.device.findFirst({
    where: {
      userId,
      bundleId: HC_DEVICE_BUNDLE_ID,
      id: { not: phone.deviceId },
    },
    select: { id: true },
  });
  return other !== null;
}
