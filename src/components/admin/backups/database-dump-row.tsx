"use client";

/**
 * The nightly whole-database dump, as one row on the backups card.
 *
 * The account copies below it restore one account on this server; the dump is
 * the copy that rebuilds the server. So the row leads the card and says three
 * things: when the newest good dump was taken, its size and place, whether the
 * newest run failed (or, with a bucket, did not get its dump there), and
 * whether this server can keep a dump at all. A
 * directory inside the container (the image's own, without the volume) is
 * writable and still keeps nothing past the next update, so "kept on this
 * server" is only said of a directory that survives it.
 */
import { AlertTriangle, HardDrive } from "lucide-react";

import { Notice } from "@/components/ui/notice";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { formatBytes } from "@/lib/format/bytes";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { databaseDumpProblems } from "@/lib/database-backup/dump-problems";
import type { DatabaseBackupHealth } from "@/lib/database-backup/health";
import type { LifecycleVerdict } from "@/lib/jobs/offhost-lifecycle";

function whereKept(
  good: NonNullable<DatabaseBackupHealth["lastGood"]>,
  t: ReturnType<typeof useTranslations>["t"],
) {
  if (good.local && good.offhost) {
    return t("admin.section.backups.database.whereBoth");
  }
  if (good.offhost) return t("admin.section.backups.database.whereOffhost");
  return t("admin.section.backups.database.whereLocal");
}

/**
 * How long a deleted account stays in the dumps: the operator's side of the
 * deletion promise (GDPR retention of backups). The card says it once, behind
 * its (i); null when this server keeps no dump and no bucket rule applies.
 */
export function databaseDumpRetention(
  health: DatabaseBackupHealth,
  bucketLifecycle: LifecycleVerdict | null,
  t: ReturnType<typeof useTranslations>["t"],
): string | null {
  const lines = [
    health.localPersistent
      ? t("admin.section.backups.database.retentionLocal", {
          nights: health.keepNightly,
        })
      : null,
    bucketLifecycle?.state === "configured"
      ? t("admin.section.backups.database.retentionOffhost", {
          days: bucketLifecycle.expirationDays ?? 0,
        })
      : null,
  ].filter((line): line is string => line !== null);
  return lines.length > 0 ? lines.join(" ") : null;
}

export function DatabaseDumpRow({
  health,
  bucketLifecycle,
}: {
  health: DatabaseBackupHealth;
  /** The bucket's rule for `database/`; null when nothing goes off-host. */
  bucketLifecycle: LifecycleVerdict | null;
}) {
  const { t, locale } = useTranslations();
  const fmt = useFormatters();
  const good = health.lastGood;
  const problems = databaseDumpProblems(health);
  const failure = problems.failure;
  const offhostFailure = problems.offhost;

  let setupProblem: string | null = null;
  if (!health.enabled) {
    setupProblem = t("admin.section.backups.database.disabled");
  } else if (health.localDirWritable && !health.localPersistent) {
    setupProblem = health.offhostConfigured
      ? t("admin.section.backups.database.notPersistentOffhost", {
          dir: health.directory,
        })
      : t("admin.section.backups.database.notPersistent", {
          dir: health.directory,
        });
  } else if (!health.localPersistent) {
    // Without a bucket the recovery-readiness card on the same page already
    // names this as its reason; the row does not say it twice.
    setupProblem = health.offhostConfigured
      ? t("admin.section.backups.database.noDirectoryOffhost", {
          dir: health.directory,
        })
      : null;
  }

  return (
    <div className="space-y-2" data-slot="database-dump">
      <SettingRows>
        <SettingRow
          icon={HardDrive}
          label={t("admin.section.backups.database.title")}
          meta={
            <span data-slot="database-dump-last-good">
              {good
                ? t("admin.section.backups.database.lastGood", {
                    when: fmt.dateTime(good.at),
                    size: formatBytes(good.sizeBytes ?? 0, locale),
                    where: whereKept(good, t),
                  })
                : t("admin.section.backups.database.none")}
            </span>
          }
        />
      </SettingRows>

      {failure ? (
        <Notice
          icon={AlertTriangle}
          tone="destructive"
          role="alert"
          data-slot="database-dump-failed"
          title={t("admin.section.backups.database.failedTitle")}
        >
          <p>
            {t("admin.section.backups.database.failedDescription", {
              when: fmt.dateTime(failure.at),
              reason: failure.error,
            })}
          </p>
        </Notice>
      ) : null}

      {offhostFailure ? (
        <Notice
          icon={AlertTriangle}
          tone="destructive"
          role="alert"
          data-slot="database-dump-offhost-failed"
          title={t("admin.section.backups.database.offhostFailedTitle")}
        >
          <p>
            {t("admin.section.backups.database.failedDescription", {
              when: fmt.dateTime(offhostFailure.at),
              reason: offhostFailure.error,
            })}
          </p>
          <p>
            {offhostFailure.lastUploadAt
              ? t("admin.section.backups.database.offhostLastUpload", {
                  when: fmt.dateTime(offhostFailure.lastUploadAt),
                })
              : t("admin.section.backups.database.offhostNeverUploaded")}
          </p>
        </Notice>
      ) : null}

      {bucketLifecycle?.state === "missing" ? (
        <Notice
          icon={AlertTriangle}
          tone="warning"
          role="alert"
          data-slot="database-dump-no-lifecycle"
        >
          {t("admin.section.backups.database.retentionOffhostMissing")}
        </Notice>
      ) : null}

      {setupProblem ? (
        <Notice
          icon={AlertTriangle}
          tone="warning"
          role="alert"
          data-slot="database-dump-setup"
        >
          {setupProblem}
        </Notice>
      ) : null}
    </div>
  );
}
