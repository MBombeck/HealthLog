"use client";

/**
 * Settings → Integrations → Document archives: the folders documents are read
 * from (#1617). Two cards beside the Paperless-ngx and Papra one:
 *
 *   - a Google Drive folder, shared with a service account whose JSON key is
 *     chosen here, read only and never shown again;
 *   - a folder on this server, below the operator's `DOCUMENT_FOLDER_ROOT`,
 *     for an administrator only.
 *
 * Only in the person's own record (a delegate or a managed profile's guardian
 * never manages the record's folders; the routes refuse every switch), and
 * only while a kind can be set up or one is still stored (so it can be
 * removed). Save checks the folder before it is stored and says why when it
 * cannot be used. The last read is a row with its outcome; the one
 * guide link sits at the end. No help text (aus-einem-guss rule 4).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderSync, HardDrive, Loader2 } from "lucide-react";
import { useState, type ChangeEvent } from "react";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { WrittenOutcomeLine } from "@/components/outcome/written-outcome-line";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { FilePicker } from "@/components/ui/file-picker";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SettingLinkRow } from "@/components/ui/setting-link-row";
import { SettingRows } from "@/components/ui/setting-row";
import { useAuth } from "@/hooks/use-auth";
import { useRecordCapabilities } from "@/hooks/use-record-capabilities";
import {
  ApiError,
  apiDelete,
  apiGet,
  apiPost,
  apiPut,
} from "@/lib/api/api-fetch";
import type {
  DocumentFolderKind,
  DocumentFolderOutcome,
  DocumentFolderSourceDto,
  DocumentFoldersStatusDto,
} from "@/lib/documents/folders/types";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  pollAttemptCount,
  startedRunInterval,
  type StartedRun,
} from "@/lib/queries/refetch-interval";
import { queryKeys } from "@/lib/query-keys";

/** The setup guide: service account, sharing the folder, the server folder. */
export const DOCUMENT_FOLDERS_GUIDE_URL =
  "https://docs.healthlog.dev/guides/document-folders/";

const ROUTE = "/api/documents/folders";
const SLUG: Record<DocumentFolderKind, string> = {
  GOOGLE_DRIVE: "drive",
  SERVER_FOLDER: "server",
};
const K = "settings.documentFolders";

/**
 * The person's folders, read only in their own record. With `started`, the
 * read of `kind` a card just asked for, until it has stamped its outcome.
 */
export function useDocumentFolders(
  kind?: DocumentFolderKind,
  started: StartedRun | null = null,
) {
  const { user } = useAuth();
  const caps = useRecordCapabilities();
  const ownRecord = user !== null && user !== undefined && !caps.inSharedRecord;
  const query = useQuery({
    queryKey: queryKeys.documentFolders(),
    enabled: ownRecord,
    queryFn: () => apiGet<DocumentFoldersStatusDto>(ROUTE),
    staleTime: 30_000,
    refetchInterval: ({ state }) =>
      startedRunInterval(
        started,
        state.data?.sources.find((s) => s.kind === kind)?.lastAttemptAt ?? null,
        state,
      ),
  });
  return { ownRecord, query };
}

/** The sentence for a refused save, by the route's error code. */
const ERROR_KEY: Record<string, string> = {
  invalid_folder: "invalidFolder",
  invalid_key: "invalidKey",
  key_required: "keyRequired",
  auth_refused: "authRefused",
  api_disabled: "apiDisabled",
  folder_not_found: "folderNotFound",
  not_a_folder: "notAFolder",
  root_missing: "rootMissing",
  rate_limited: "rateLimited",
  upstream_error: "upstreamError",
  unreachable: "unreachable",
};

function errorText(
  err: unknown,
  t: (key: string) => string,
  kind: DocumentFolderKind,
): string {
  const code =
    err instanceof ApiError && typeof err.meta?.errorCode === "string"
      ? err.meta.errorCode.replace(/^documents\.folders\./, "")
      : "";
  const server = kind === "SERVER_FOLDER";
  const key =
    server && code === "invalid_folder"
      ? "invalidPath"
      : server && code === "folder_not_found"
        ? "serverNotFound"
        : Object.hasOwn(ERROR_KEY, code)
          ? ERROR_KEY[code]
          : "saveFailed";
  return t(`${K}.error.${key}`);
}

export function DocumentFoldersCards() {
  const { ownRecord, query } = useDocumentFolders();
  const { t } = useTranslations();
  const data = query.data;
  if (ownRecord && query.isError && !data) {
    return (
      <SettingsCard data-testid="document-folder-card-error">
        <QueryErrorRow
          inset
          error={query.error}
          slot="document-folders-error"
          message={t(`${K}.error.loadFailed`)}
          onRetry={() => void query.refetch()}
        />
      </SettingsCard>
    );
  }
  if (!ownRecord || !data) return null;
  const stored = (kind: DocumentFolderKind) =>
    data.sources.find((s) => s.kind === kind) ?? null;
  const drive = stored("GOOGLE_DRIVE");
  const server = stored("SERVER_FOLDER");
  return (
    <>
      {data.driveAvailable || drive ? (
        <FolderCard
          kind="GOOGLE_DRIVE"
          source={drive}
          editable={data.driveAvailable}
          guide
        />
      ) : null}
      {data.serverAvailable || server ? (
        <FolderCard
          kind="SERVER_FOLDER"
          source={server}
          editable={data.serverAvailable}
          guide={!(data.driveAvailable || drive)}
        />
      ) : null}
    </>
  );
}

/** The folder form: its fields, the three writes and what the card shows. */
function useFolderForm(
  kind: DocumentFolderKind,
  source: DocumentFolderSourceDto | null,
  editable: boolean,
) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const queryClient = useQueryClient();
  const isDrive = kind === "GOOGLE_DRIVE";
  const sub = isDrive ? `${K}.drive` : `${K}.server`;
  const route = `${ROUTE}/${SLUG[kind]}`;

  const [folder, setFolder] = useState(source?.folderRef ?? "");
  const [keyText, setKeyText] = useState<string | null>(null);
  const [keyName, setKeyName] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<StartedRun | null>(null);
  useDocumentFolders(kind, started);

  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: queryKeys.documentFolders() });

  const save = useMutation({
    mutationFn: () =>
      apiPut<DocumentFolderSourceDto>(route, {
        folder: folder.trim(),
        ...(keyText !== null ? { serviceAccountKey: keyText } : {}),
        enabled: true,
      }),
    onMutate: () => setError(null),
    onSuccess: () => {
      setKeyText(null);
      setKeyName(null);
      toastWrittenOutcome("success", t(`${K}.saved`));
      void refresh();
    },
    onError: (err) => setError(errorText(err, t, kind)),
  });
  const readNow = useMutation({
    mutationFn: () => apiPost(`${route}/read`, {}),
    onMutate: (): StartedRun => {
      setError(null);
      const state = queryClient.getQueryState(queryKeys.documentFolders());
      return {
        lastAttemptAt: source?.lastAttemptAt ?? null,
        polls: state ? pollAttemptCount(state) : 0,
      };
    },
    onSuccess: (_answer, _vars, before) => {
      // The read runs in the background; its outcome lands on this card.
      setStarted(before);
      toastWrittenOutcome("success", t(`${K}.readStarted`));
      void refresh();
    },
    onError: () => setError(t(`${K}.error.readFailed`)),
  });
  const remove = useMutation({
    mutationFn: () => apiDelete(route),
    onSuccess: () => {
      setFolder("");
      setKeyText(null);
      setKeyName(null);
      setError(null);
      toastWrittenOutcome("success", t(`${K}.removed`));
      void refresh();
    },
    onError: () => setError(t(`${K}.error.removeFailed`)),
  });

  async function pickKey(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    setKeyName(file.name);
    setKeyText(file.size > 16 * 1024 ? "" : await file.text());
  }

  const busy = save.isPending || readNow.isPending || remove.isPending;
  const canSave =
    editable &&
    !busy &&
    folder.trim() !== "" &&
    (!isDrive || keyText !== null || source?.hasKey === true);
  const last = source?.lastAttemptAt
    ? `${fmt.dateTime(new Date(source.lastAttemptAt))}, ${outcomeText(
        source,
        t,
      )}`
    : null;
  return {
    t,
    sub,
    isDrive,
    folder,
    setFolder,
    keyName,
    keyText,
    error,
    save,
    readNow,
    remove,
    pickKey,
    busy,
    canSave,
    last,
  };
}

function FolderCard({
  kind,
  source,
  editable,
  guide,
}: {
  kind: DocumentFolderKind;
  source: DocumentFolderSourceDto | null;
  /** False when only removing the stored folder is possible. */
  editable: boolean;
  /** The one docs link of the sheet rides on its first card. */
  guide: boolean;
}) {
  const {
    t,
    sub,
    isDrive,
    folder,
    setFolder,
    keyName,
    error,
    save,
    readNow,
    remove,
    pickKey,
    busy,
    canSave,
    last,
  } = useFolderForm(kind, source, editable);

  return (
    <SettingsCard data-testid={`document-folder-card-${SLUG[kind]}`}>
      <SettingsCardHeader
        icon={isDrive ? FolderSync : HardDrive}
        title={t(`${sub}.title`)}
      />
      <form
        className="space-y-4"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSave) save.mutate();
        }}
        data-slot={`document-folder-form-${SLUG[kind]}`}
      >
        {editable ? (
          <>
            <div className="space-y-1.5">
              <Label htmlFor={`document-folder-${SLUG[kind]}`}>
                {t(`${sub}.folder`)}
              </Label>
              <Input
                id={`document-folder-${SLUG[kind]}`}
                value={folder}
                onChange={(event) => setFolder(event.target.value)}
                placeholder={t(`${sub}.folderPlaceholder`)}
                maxLength={isDrive ? 2048 : 1024}
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="none"
              />
            </div>
            {isDrive ? (
              <div className="space-y-1.5">
                <Label htmlFor="document-folder-drive-key">
                  {t(`${sub}.key`)}
                </Label>
                <FilePicker
                  id="document-folder-drive-key"
                  accept=".json,application/json"
                  onChange={(event) => void pickKey(event)}
                  fileName={
                    keyName ?? (source?.hasKey ? t(`${sub}.keySaved`) : null)
                  }
                  label={t(`${sub}.keyChoose`)}
                  disabled={busy}
                  data-slot="document-folder-drive-key"
                />
              </div>
            ) : null}
          </>
        ) : null}

        {source && !editable ? (
          <p className="text-sm break-all">{source.folderRef}</p>
        ) : null}
        {isDrive && source?.serviceAccountEmail ? (
          <p className="text-sm break-all select-all">
            {source.serviceAccountEmail}
          </p>
        ) : null}
        {last ? (
          <p
            className="text-muted-foreground text-xs"
            data-testid={`document-folder-last-${SLUG[kind]}`}
          >
            {last}
          </p>
        ) : null}
        {guide ? (
          <SettingRows>
            <SettingLinkRow
              href={DOCUMENT_FOLDERS_GUIDE_URL}
              label={t(`${K}.guide`)}
            />
          </SettingRows>
        ) : null}

        {error ? (
          <WrittenOutcomeLine
            outcome="failed"
            message={error}
            testId={`document-folder-error-${SLUG[kind]}`}
          />
        ) : null}

        <SettingsCardActions>
          {source ? (
            <ConfirmButton
              slot={`document-folder-remove-${SLUG[kind]}`}
              destructive
              size="sm"
              label={t(`${K}.remove`)}
              title={t(`${K}.removeTitle`)}
              body={t(`${K}.removeBody`)}
              confirmLabel={t(`${K}.remove`)}
              pending={remove.isPending}
              onConfirm={() => remove.mutate()}
            />
          ) : null}
          {source && editable ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => readNow.mutate()}
            >
              {t(`${K}.readNow`)}
            </Button>
          ) : null}
          {editable ? (
            <Button type="submit" size="sm" disabled={!canSave}>
              {save.isPending ? (
                <Loader2
                  className="size-4 animate-spin motion-reduce:animate-none"
                  aria-hidden
                />
              ) : null}
              {t("common.save")}
            </Button>
          ) : null}
        </SettingsCardActions>
      </form>
    </SettingsCard>
  );
}

/** The last read's outcome as the person reads it. */
const OUTCOME_KEY: Record<DocumentFolderOutcome, string> = {
  ok: "nothingNew",
  some_failed: "someFailed",
  more_pending: "morePending",
  auth_refused: "authRefused",
  api_disabled: "apiDisabled",
  key_missing: "keyMissing",
  folder_not_found: "folderNotFound",
  not_a_folder: "notAFolder",
  rate_limited: "rateLimited",
  upstream_error: "upstreamError",
  unreachable: "unreachable",
  root_missing: "rootMissing",
  quota_exceeded: "quotaExceeded",
};

function outcomeText(
  source: DocumentFolderSourceDto,
  t: (key: string, values?: Record<string, string | number>) => string,
): string {
  const outcome = source.lastOutcome;
  if (!outcome) return t(`${K}.outcome.unknown`);
  if (outcome === "ok" && source.lastImportedCount > 0) {
    return t(`${K}.outcome.imported`, { count: source.lastImportedCount });
  }
  if (outcome === "some_failed" && source.lastImportedCount > 0) {
    const imported = t(`${K}.outcome.imported`, {
      count: source.lastImportedCount,
    });
    return `${imported}, ${t(`${K}.outcome.someFailed`)}`;
  }
  return t(`${K}.outcome.${OUTCOME_KEY[outcome]}`, {
    count: source.lastImportedCount,
  });
}
