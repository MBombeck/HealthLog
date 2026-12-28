/**
 * The folders documents are read from (#1617), with both backup ends in one
 * file.
 *
 * The configuration travels: which Drive folder, which service account it is
 * shared with, which folder on the server, and whether each is switched on.
 * The service account key does not. A backup file is not a credential store
 * (the reasoning of `ApiToken` and `DocumentSourceConnection` in the backup
 * plan), so a Drive folder restored onto another host reads "key missing"
 * until the person enters it again. Restored onto the host that holds the
 * account's key for the same folder, the key stays: the restore replaces the
 * configuration, not the credential beside it. The read schedule and the last
 * outcome are this host's bookkeeping and start fresh; the documents the
 * folders brought in travel with the vault, under their source keys, so the
 * next read skips what was imported and deleted before.
 */
import type {
  BackupExportContext,
  BackupExportPart,
} from "@/lib/export/export-context";
import type { RestoreContext } from "@/lib/export/restore-context";

// ── Export ───────────────────────────────────────────────────────────────────

export async function buildDocumentFoldersBackupPart(
  ctx: BackupExportContext,
): Promise<BackupExportPart> {
  const rows = await ctx.prisma.documentFolderSource.findMany({
    where: { userId: ctx.userId },
    select: {
      kind: true,
      folderRef: true,
      serviceAccountEmail: true,
      enabled: true,
      createdAt: true,
    },
    orderBy: [{ kind: "asc" }, { id: "asc" }],
  });
  return {
    section: {
      documentFolderSources: rows.map((r) => ({
        kind: r.kind,
        folderRef: r.folderRef,
        serviceAccountEmail: r.serviceAccountEmail,
        enabled: r.enabled,
        createdAt: r.createdAt.toISOString(),
      })),
    },
    counts: { documentFolderSources: rows.length },
  };
}

// ── Restore ──────────────────────────────────────────────────────────────────

/**
 * Replace the account's folders with the file's. A Drive folder that names the
 * same folder and service account as the one stored keeps its stored key;
 * every other one arrives without a key.
 *
 * A folder a former guardian had read ended with the claim: a copy that holds
 * their setup puts none back, and the person's own folders stay.
 */
export async function restoreDocumentFolders(
  ctx: RestoreContext,
): Promise<void> {
  const { tx, ownerId, payload } = ctx;
  if (ctx.links.guardianSetupEndedAt) {
    ctx.cleared.documentFolderSources = 0;
    const links = payload.documentFolderSources.length;
    if (links > 0) {
      ctx.skips.push({
        catalogue: "accountSetting",
        key: "documentFolderSources",
        links,
      });
    }
    return;
  }
  const held = await tx.documentFolderSource.findMany({
    where: { userId: ownerId },
    select: {
      kind: true,
      folderRef: true,
      serviceAccountEmail: true,
      serviceAccountKeyEncrypted: true,
    },
  });
  const cleared = await tx.documentFolderSource.deleteMany({
    where: { userId: ownerId },
  });
  ctx.cleared.documentFolderSources = cleared.count;
  const seen = new Set<string>();
  for (const source of payload.documentFolderSources) {
    // One per kind, as the unique index holds; a hand-edited file naming a
    // kind twice keeps the first.
    if (seen.has(source.kind)) continue;
    seen.add(source.kind);
    const same = held.find(
      (row) =>
        row.kind === source.kind &&
        row.folderRef === source.folderRef &&
        row.serviceAccountEmail === source.serviceAccountEmail,
    );
    await tx.documentFolderSource.create({
      data: {
        userId: ownerId,
        kind: source.kind,
        folderRef: source.folderRef,
        serviceAccountEmail: source.serviceAccountEmail,
        serviceAccountKeyEncrypted: same?.serviceAccountKeyEncrypted ?? null,
        enabled: source.enabled,
        ...(source.createdAt ? { createdAt: new Date(source.createdAt) } : {}),
      },
    });
  }
}
