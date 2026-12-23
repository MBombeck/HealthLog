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
 *   - A phone's newer figure always replaces its own older one, up or down,
 *     and its 0 clears its own only.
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
 * replaces it.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { HC_DEVICE_BUNDLE_ID } from "@/lib/health-connect/pairing";
import { withJobLock } from "@/lib/jobs/job-lock";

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

type Db = Pick<
  PrismaClient,
  "device" | "$executeRawUnsafe" | "$queryRawUnsafe"
>;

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
 * Run the write of a phone's figures while no other phone of the account
 * writes its own: keeping the figure, reading the others and writing the
 * largest are separate statements, and two phones do sync at once. Fails the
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
 * The caller has already left out what the server does not take: a refused or
 * excluded figure is not kept here either.
 */
export async function settlePhoneFigures(
  db: Db,
  userId: string,
  phone: SendingPhone,
  figure: string,
  sent: readonly PhoneFigure[],
): Promise<SettledFigure[]> {
  if (sent.length === 0) return [];
  const slots = [...new Set(sent.map((s) => s.slot))];
  // What an earlier install on this phone counted, its device gone or not.
  await db.$executeRawUnsafe(
    `DELETE FROM "health_connect_phone_figures"
      WHERE "user_id" = $1 AND "figure" = $2 AND "slot" = ANY($3::text[])
        AND "device_id" <> $4 AND "model" IS NOT DISTINCT FROM $5
        AND NOT ("device_id" = ANY($6::text[]))`,
    userId,
    figure,
    slots,
    phone.deviceId,
    phone.model,
    await otherPhones(db, userId, phone),
  );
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
    slots,
  );
  const bySlot = new Map<string, typeof rows>();
  for (const row of rows) {
    const held = bySlot.get(row.slot);
    if (held) held.push(row);
    else bySlot.set(row.slot, [row]);
  }
  return sent.map((entry) => {
    const held = bySlot.get(entry.slot) ?? [];
    const own = held.find((row) => row.device_id === phone.deviceId);
    const others = held
      .filter((row) => row.device_id !== phone.deviceId)
      .map((row) => row.amount);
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

/** One statement for the whole set; an older computation changes nothing. */
async function keepPhoneFigures(
  db: Pick<Db, "$executeRawUnsafe">,
  userId: string,
  phone: SendingPhone,
  figure: string,
  sent: readonly PhoneFigure[],
): Promise<void> {
  const figures = lastPerSlot(sent);
  await db.$executeRawUnsafe(
    `INSERT INTO "health_connect_phone_figures" AS f
            ("user_id", "figure", "slot", "device_id", "model", "amount", "computed_at")
     SELECT $1, $2, u.slot, $3, $4, u.amount, u.computed_at::timestamp(3)
       FROM unnest($5::text[], $6::float8[], $7::text[])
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
    phone.model,
    figures.map((f) => f.slot),
    figures.map((f) => f.value),
    // As UTC wall time, the way Prisma stores a DateTime.
    figures.map((f) => f.computedAt?.toISOString().replace("Z", "") ?? null),
  );
}
