/**
 * The restore half of the account-settings domain: write what
 * `admitAccountSettings` admits onto the account row, inside the restore's
 * transaction.
 */
import type { Prisma } from "@/generated/prisma/client";
import {
  admitAccountSettings,
  type AccountSettingsBackupEntry,
} from "@/lib/export/account-settings-backup";
import { USER_RESET } from "@/lib/data-wipe/wipe-plan";
import { HANDOVER_RESET_COLUMNS } from "@/lib/managed-profiles/handover-standing-access";
import { remapMedicationListCategoryOrder } from "@/lib/medication-list-layout";

/** The slice of a parsed backup this restore consumes. */
export interface AccountSettingsRestoreInput {
  /** Absent from every file written before the section existed. */
  accountSettings?: AccountSettingsBackupEntry | null;
}

/** Where the copy being restored came from. */
export interface AccountSettingsRestoreSource {
  /**
   * The copy was uploaded into this account from a file another account
   * wrote (`backup-upload-type.ts`), so its settings are that author's word.
   */
  retargeted: boolean;
  /**
   * The record was claimed by its person after the copy was written
   * (`claimedSinceCopy`), so the copy holds a guardian's setup.
   */
  claimedSince: boolean;
  /**
   * Custom medication category keys the medications step re-minted, file key
   * to new key. The list layout's category order is rewritten through it.
   */
  medicationCategoryKeyBySourceKey?: ReadonlyMap<string, string>;
}

export interface AccountSettingsRestoreResult {
  /** How many setting columns were written. */
  applied: number;
  /** What the file carried and the account did not take, by column. */
  refused: string[];
  /** Whether a unit preference changed, so stored texts quote old units. */
  unitsChanged: boolean;
}

/**
 * Put the account's settings back, inside the caller's transaction.
 *
 * Only the columns `admitAccountSettings` admitted, and only setting columns
 * can be admitted. Identity, credentials and the host's own bookkeeping on
 * the row are never in the write, so they stay exactly as the receiving
 * account has them. A file without the section leaves the row untouched,
 * which is how every backup written before the section existed restores.
 *
 * An admin's own copy is the operator's configuration and is read under the
 * operator's AI endpoint policy. A retargeted copy never is: the admin chose
 * where it went, but the file's author wrote its settings.
 */
export async function restoreAccountSettings(
  tx: Prisma.TransactionClient,
  ownerId: string,
  payload: AccountSettingsRestoreInput,
  source: AccountSettingsRestoreSource,
): Promise<AccountSettingsRestoreResult> {
  const entry = payload.accountSettings;
  if (!entry) return { applied: 0, refused: [], unitsChanged: false };

  const current = await tx.user.findUniqueOrThrow({
    where: { id: ownerId },
    select: {
      role: true,
      unitPreference: true,
      glucoseUnit: true,
    },
  });
  const { data, refused } = admitAccountSettings(entry, {
    operatorTrusted: !source.retargeted && current.role === "ADMIN",
  });

  // What the claim took off the account stays off: the person keeps what they
  // set up since, and the report names what the copy would have brought back.
  if (source.claimedSince) {
    const file: Record<string, unknown> = data;
    for (const column of HANDOVER_RESET_COLUMNS) {
      if (!(column in file)) continue;
      if (file[column] !== USER_RESET[column]) refused.push(column);
      delete file[column];
    }
  }

  if (
    "medicationListLayoutJson" in data &&
    source.medicationCategoryKeyBySourceKey
  ) {
    data.medicationListLayoutJson = remapMedicationListCategoryOrder(
      data.medicationListLayoutJson,
      source.medicationCategoryKeyBySourceKey,
    );
  }

  const columns = Object.keys(data);
  if (columns.length > 0) {
    await tx.user.update({
      where: { id: ownerId },
      data: data as Prisma.UserUpdateInput,
    });
  }

  return {
    applied: columns.length,
    refused,
    unitsChanged:
      ("unitPreference" in data &&
        data.unitPreference !== current.unitPreference) ||
      ("glucoseUnit" in data && data.glucoseUnit !== current.glucoseUnit),
  };
}
