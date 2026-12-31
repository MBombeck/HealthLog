import { Loader2, Upload } from "lucide-react";
import type { ChangeEvent, RefObject } from "react";

import { ReproofCancelledError } from "@/components/settings/security-section/use-recent-proof";
import { Button } from "@/components/ui/button";
import { SettingRow, SettingRows } from "@/components/ui/setting-row";
import { useTranslations } from "@/lib/i18n/context";

import { BackupTargetDialog } from "./backup-target-dialog";
import type { useBackupUpload } from "./use-backup-upload";
import { FileInput } from "@/components/ui/file-picker";

/**
 * The upload card, and for a file whose account is not on this server, the
 * dialog that sends it again into an account the admin picks. The dialog is
 * mounted per refused file, so every file starts from a clean form.
 */
export function BackupUpload({
  flow,
}: {
  flow: ReturnType<typeof useBackupUpload>;
}) {
  const {
    upload,
    fileInputRef,
    handleFileChange,
    orphan,
    uploadInto,
    closeOrphan,
  } = flow;
  return (
    <>
      <BackupUploadCard
        pending={upload.isPending || uploadInto.isPending}
        fileInputRef={fileInputRef}
        onFileChange={handleFileChange}
      />
      {orphan ? (
        <BackupTargetDialog
          file={orphan}
          pending={uploadInto.isPending}
          error={
            uploadInto.error instanceof ReproofCancelledError
              ? null
              : uploadInto.error
          }
          onSubmit={(target) => uploadInto.mutate(target)}
          onClose={closeOrphan}
        />
      ) : null}
    </>
  );
}

/**
 * The upload row, last on the card: a copy that is not in the list above it
 * comes in from a file and joins it. The visible button proxies a hidden
 * file input so the layout stays clean while keyboard and screen-reader users
 * keep a labelled control.
 */
export function BackupUploadCard({
  pending,
  fileInputRef,
  onFileChange,
}: {
  pending: boolean;
  fileInputRef: RefObject<HTMLInputElement | null>;
  onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
}) {
  const { t } = useTranslations();
  return (
    <SettingRows>
      <SettingRow
        label={t("admin.section.backups.uploadTitle")}
        // At large text the button takes the line under the name.
        className="flex-wrap [&_[data-slot=setting-row-trailing]]:ml-auto"
        meta={
          // The file format and size the upload takes.
          <span
            data-slot="backup-upload-help"
            className="text-muted-foreground"
          >
            {t("admin.section.backups.uploadHelp")}
          </span>
        }
        trailing={
          <>
            <FileInput
              ref={fileInputRef}
              accept="application/json,.json,application/gzip,.gz"
              className="sr-only"
              onChange={onFileChange}
              aria-label={t("admin.section.backups.uploadButton")}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => fileInputRef.current?.click()}
            >
              {pending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
              ) : (
                <Upload className="h-3.5 w-3.5" />
              )}
              {t("admin.section.backups.uploadButton")}
            </Button>
          </>
        }
      />
    </SettingRows>
  );
}
