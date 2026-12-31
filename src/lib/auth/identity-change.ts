/**
 * What a change to an account's identity fields must refresh.
 *
 * Four writers set these fields on a user row: the profile PUT
 * (`applyProfileUpdate`), the timezone picker (`/api/auth/me/timezone`), a
 * record's settings (`/api/record-settings/[family]`), and a Guardian editing a
 * managed profile (`updateManagedProfile`). Each used to carry its own list of
 * side effects, and the lists disagreed: the managed-profile edit refreshed
 * nothing, so a profile's day grid and compliance stayed in the old zone and
 * its age- and sex-dependent targets stayed stale until the caches aged out.
 * Every writer calls this once the write has committed. What must not come
 * apart from the zone itself is written with it, in `writeUserTimezone`.
 */
import type { Prisma, User } from "@/generated/prisma/client";
import {
  invalidateUserMedications,
  invalidateUserProfile,
} from "@/lib/cache/invalidate";
import { noteBpWeekZone } from "@/lib/bp-home-week/zone-history";
import { auditLog } from "@/lib/auth/audit";
import { TIMEZONE_CHANGE_ACTION } from "@/lib/auth/timezone-change";
import { prisma } from "@/lib/db";
import { reconsiderDailyResults } from "@/lib/insights/daily-results/refresh";
import { describeError } from "@/lib/logging/describe-error";
import { enqueueSupplementNutrientRecompute } from "@/lib/medications/ingredients/recompute-job";
import { dateOnlyKey } from "@/lib/tz/date-only";
import { invalidateUserTimezone } from "@/lib/tz/resolver";
import { lockUserRow } from "@/lib/user-row-lock";

export interface IdentityFieldsChanged {
  /** Height, date of birth or sex was written with another value. */
  anthropometrics: boolean;
  /** The timezone was written with a value other than the one stored. */
  timezone: boolean;
  /** The first day of the week was written (#1809). Optional: only the profile writer sets it. */
  weekStart?: boolean;
}

/** The fields of the user row that {@link identityChange} compares. */
export const IDENTITY_SELECT = {
  heightCm: true,
  dateOfBirth: true,
  gender: true,
  timezone: true,
} as const;

type Identity = Pick<User, keyof typeof IDENTITY_SELECT>;

/**
 * What a write changes: the row as it stood before, against the fields the
 * write sets. A form sends every field it shows, so a field that is present
 * says nothing by itself, and each reported change has weeks of stored
 * results read again.
 */
export function identityChange(
  before: Identity | null,
  written: { readonly [K in keyof Identity]?: unknown },
): Pick<IdentityFieldsChanged, "anthropometrics" | "timezone"> {
  // A date of birth is stored at midnight or at noon UTC, by the writer.
  const plain = (value: unknown) =>
    value instanceof Date ? dateOnlyKey(value) : (value ?? null);
  const differs = (key: keyof Identity) =>
    written[key] !== undefined && plain(written[key]) !== plain(before?.[key]);
  return {
    anthropometrics:
      differs("heightCm") || differs("dateOfBirth") || differs("gender"),
    timezone: differs("timezone"),
  };
}

/**
 * Runs a write that sets an account's timezone, and notes the zone on a
 * running blood pressure week in the same transaction.
 *
 * The week reads each reading on the zone that held when it was taken. A zone
 * stored without the note would file the readings after it on the wrong clock
 * for good, and sending it again would not help: it is the stored one by then.
 * The row is locked first, so of two overlapping writes the later one also
 * notes last, and a week that starts meanwhile waits for the zone.
 *
 * A changed zone is audited here with the one before it: a dose taken before
 * the move is read on the old clock (`take-before-move.ts`).
 *
 * Every write to the account inside `write` must go through its `tx`. A caller
 * that is in a transaction already passes it as `outer`.
 */
export function writeUserTimezone<T>(
  userId: string,
  write: (tx: Prisma.TransactionClient) => Promise<T>,
  outer?: Prisma.TransactionClient,
): Promise<T> {
  const run = async (tx: Prisma.TransactionClient) => {
    await lockUserRow(tx, userId);
    const zone = async () =>
      (
        await tx.user.findUnique({
          where: { id: userId },
          select: { timezone: true },
        })
      )?.timezone ?? null;
    const previous = await zone();
    const written = await write(tx);
    await noteBpWeekZone(tx, userId, new Date());
    const next = await zone();
    if (next !== previous) {
      await auditLog(TIMEZONE_CHANGE_ACTION, {
        userId,
        client: tx,
        details: { previous, next },
      });
    }
    return written;
  };
  return outer ? run(outer) : prisma.$transaction(run);
}

export async function afterIdentityFieldsChanged(
  userId: string,
  changed: IdentityFieldsChanged,
): Promise<void> {
  // The targets grid (BMI band, BP-by-age range, body-fat band), the
  // derived-score baseline (age, sex, height) and the analytics snapshot.
  // A week start moves every weekly bucket the analytics snapshot holds.
  if (changed.anthropometrics || changed.weekStart) {
    invalidateUserProfile(userId);
  }
  // The resolved zone is cached for a minute in process.
  if (changed.timezone) invalidateUserTimezone(userId);
  // Which day a workout counts on, and what age and sex make of its pulse.
  if (changed.timezone || changed.anthropometrics) {
    // The write has committed: a mark that fails must not fail the save.
    try {
      await reconsiderDailyResults(prisma, userId);
    } catch (err) {
      console.warn("[daily-results] marking failed:", describeError(err));
    }
  }
  if (changed.timezone) {
    // The medication payloads are computed in the zone but keyed by the
    // user alone, so the next read would serve the old zone's day grid.
    invalidateUserMedications(userId);
    // Supplement nutrient rows are keyed by the local day of the dose.
    await enqueueSupplementNutrientRecompute(userId);
  }
}
