"use client";

/**
 * `<McpSection>` — Settings → MCP connector. v1.22.0.
 *
 * One card co-locating the two things a self-hoster needs to connect an external
 * assistant (Claude.ai / ChatGPT) to their own data over the remote MCP
 * endpoint:
 *
 *   1. the off-by-default `mcp` module toggle (the opt-in switch that turns the
 *      `/mcp` surface on for this account — it answers 404 until then), and
 *   2. a dedicated `health:read`-scoped token (mint shown once, copy, list with
 *      last-used, revoke). This is the manual / stdio path; cloud connectors get
 *      the same scope automatically through the OAuth flow.
 *
 * The minted token is NEVER `medication:ingest` and NEVER `["*"]` — it is the
 * least-privilege read scope and nothing more.
 */
import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, Key, Link2, Loader2, Plug } from "lucide-react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { QueryErrorCard } from "@/components/ui/query-error-card";
import { Skeleton } from "@/components/ui/skeleton";
import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { ModuleStateCard } from "@/components/settings/module-state-card";
import { RowMenu } from "@/components/ui/row-menu";
import {
  AccessTable,
  ScopeChips,
  accessMeta,
  tokenColumns,
  type AccessRow,
} from "@/components/settings/access-table";
import type { TokenState } from "@/lib/auth/token-state";
import { useAuth } from "@/hooks/use-auth";
import { useInstant } from "@/hooks/use-instant";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { queryKeys } from "@/lib/query-keys";
import { apiFetchRaw, apiGet } from "@/lib/api/api-fetch";
import { localizedResponseError } from "@/lib/api/localized-error";
import {
  recentProofErrorMessage,
  throwIfReproofRequired,
  useRecentProof,
} from "@/components/settings/security-section/use-recent-proof";

interface McpTokenInfo {
  id: string;
  name: string;
  permissions: string[];
  lastUsedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
  revoked: boolean;
  state: TokenState;
}

interface McpConnectionInfo {
  id: string;
  clientName: string;
  scope: string;
  createdAt: string;
  lastUsedAt: string | null;
}

export function McpSection() {
  return (
    <div className="space-y-4">
      <McpEnableCard />
      <McpConnectionsCard />
      <McpTokensCard />
    </div>
  );
}

function McpConnectionsCard() {
  const { t } = useTranslations();
  const fmt = useFormatters();
  const instant = useInstant();
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();

  const {
    data: connections,
    isError,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: queryKeys.mcpConnections(),
    queryFn: async () => apiGet<McpConnectionInfo[]>("/api/mcp/connections"),
    enabled: isAuthenticated,
  });

  async function handleRevoke(connectionId: string) {
    try {
      const res = await apiFetchRaw(`/api/mcp/connections/${connectionId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        showErrorToast(t("settings.mcp.connectionRevokeFailed"), {
          cause: res,
        });
        return;
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.mcpConnections() });
    } catch (failure) {
      showErrorToast(t("settings.mcp.connectionRevokeFailed"), {
        cause: failure,
      });
    }
  }

  const list = connections ?? [];
  // No connected client: no card (`src/lib/data/shown.ts`).
  if (!isError && !isLoading && list.length === 0) return null;

  const rows: AccessRow[] = list.map((conn) => ({
    id: conn.id,
    name: conn.clientName,
    access: <ScopeChips permissions={conn.scope.split(" ")} />,
    date: fmt.date(conn.createdAt),
    meta: accessMeta("active", conn.lastUsedAt, t, instant),
    closed: false,
    menu: (
      <RowMenu
        label={t("settings.tokenList.menuLabel", { name: conn.clientName })}
        remove={{
          label: t("settings.mcp.connectionRevoke"),
          title: t("settings.mcp.connectionRevoke"),
          body: t("settings.mcp.connectionRevokeDescription"),
          onConfirm: () => void handleRevoke(conn.id),
        }}
        slot="mcp-connection"
      />
    ),
  }));

  return (
    <SettingsCard flush>
      <SettingsCardHeader
        anchor="mcp-connections"
        icon={Link2}
        title={t("settings.mcp.connectionsTitle")}
        rows
      />
      {isError ? (
        <div className="border-t px-4 py-4 md:px-6">
          <QueryErrorCard error={error} onRetry={() => void refetch()} />
        </div>
      ) : isLoading ? (
        <div className="border-t px-4 py-4 md:px-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : (
        <AccessTable
          rows={rows}
          caption={t("settings.mcp.connectionsTitle")}
          columns={tokenColumns(t)}
          testId="mcp-connections-table"
          rowTestId="mcp-connection-row"
        />
      )}
    </SettingsCard>
  );
}

/**
 * The connector's state, with a link to the one switch in Settings > Modules.
 * Turning the module off pauses the endpoint: it refuses every call, while the
 * tokens and connections below stay as they are and work again once it is on.
 * Nothing here or in Modules revokes a token as a side effect (#1170); a token
 * goes only through its own revoke.
 */
function McpEnableCard() {
  const { t } = useTranslations();
  const { user } = useAuth();

  // The opt-in module is OFF until explicitly enabled — `user.modules.mcp` is
  // the resolved state (true only when the user turned it on).
  const enabled = user?.modules?.mcp === true;
  const endpoint =
    typeof window !== "undefined" ? `${window.location.origin}/mcp` : "/mcp";

  return (
    <ModuleStateCard
      moduleKey="mcp"
      enabled={enabled}
      icon={Plug}
      title={t("settings.mcp.enableTitle")}
      description={t("settings.mcp.enableDescription")}
      anchor="mcp-enable"
      slot="settings-mcp-state-card"
    >
      <div>
        <p className="text-muted-foreground mb-1 text-xs">
          {t("settings.mcp.endpointLabel")}
        </p>
        <code className="bg-muted block rounded p-2 font-mono text-xs break-all">
          {endpoint}
        </code>
      </div>
    </ModuleStateCard>
  );
}

function McpTokensCard() {
  const [{ t }, fmt] = [useTranslations(), useFormatters()];
  const instant = useInstant();
  const { isAuthenticated } = useAuth();
  const queryClient = useQueryClient();
  const [newName, setNewName] = useState("");
  const [allowWrite, setAllowWrite] = useState(false);
  const [newToken, setNewToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [tokenMsg, setTokenMsg] = useState<string | null>(null);
  const [tokenCopied, setTokenCopied] = useState(false);

  const {
    data: tokens,
    isError,
    error,
    isLoading,
    refetch,
  } = useQuery({
    queryKey: queryKeys.mcpTokens(),
    queryFn: async () => apiGet<McpTokenInfo[]>("/api/mcp/tokens"),
    enabled: isAuthenticated,
  });

  // A connector token outlives the session, so minting one asks for a fresh
  // proof unless the session signed in or re-proved within five minutes.
  const recentProof = useRecentProof();

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setCreating(true);
    setTokenMsg(null);
    setNewToken(null);
    try {
      const body = JSON.stringify({
        name: newName.trim(),
        // Closed choice — read-only, or read + the audience-bound write scope.
        scope: allowWrite ? "read_write" : "read",
      });
      const res = await recentProof.run(async () =>
        throwIfReproofRequired(
          await apiFetchRaw("/api/mcp/tokens", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body,
          }),
        ),
      );
      if (res.ok) {
        setNewToken((await res.json()).data.token);
        setNewName("");
        setAllowWrite(false);
        queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
      } else {
        setTokenMsg(await localizedResponseError(res, t, "common.error"));
      }
    } catch (err) {
      setTokenMsg(recentProofErrorMessage(err, t("common.networkError")));
    } finally {
      setCreating(false);
    }
  }

  async function handleCopyToken() {
    if (!newToken) return;
    try {
      await navigator.clipboard.writeText(newToken);
      setTokenCopied(true);
      toast.success(t("settings.tokenCopied"));
      setTimeout(() => setTokenCopied(false), 2_000);
    } catch (failure) {
      showErrorToast(t("settings.tokenCopyFailed"), { cause: failure });
    }
  }

  async function handleRevoke(tokenId: string) {
    try {
      const res = await apiFetchRaw(`/api/mcp/tokens/${tokenId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        showErrorToast(t("settings.tokenRevokeFailed"), { cause: res });
        return;
      }
      queryClient.invalidateQueries({ queryKey: queryKeys.mcpTokens() });
    } catch (failure) {
      showErrorToast(t("settings.tokenRevokeFailed"), { cause: failure });
    }
  }

  const rows: AccessRow[] = (tokens ?? []).map((tok) => ({
    id: tok.id,
    name: tok.name,
    access: <ScopeChips permissions={tok.permissions} />,
    date: fmt.date(tok.createdAt),
    meta: accessMeta(tok.state, tok.lastUsedAt, t, instant),
    closed: tok.state === "revoked",
    menu:
      tok.state === "revoked" ? undefined : (
        <RowMenu
          label={t("settings.tokenList.menuLabel", { name: tok.name })}
          remove={{
            label: t("settings.tokenRevokeAction"),
            title: t("settings.tokenRevoke"),
            body: t("settings.tokenRevokeDescription"),
            onConfirm: () => void handleRevoke(tok.id),
          }}
          slot="mcp-token"
        />
      ),
  }));

  return (
    <SettingsCard flush>
      {recentProof.dialog}
      <SettingsCardHeader
        anchor="mcp-tokens"
        icon={Key}
        title={t("settings.mcp.tokensTitle")}
        rows
      />
      <SettingRows>
        <SwitchRow
          label={t("settings.mcp.writeScopeToggleLabel")}
          description={t("settings.mcp.writeScopeNote")}
          checked={allowWrite}
          onCheckedChange={setAllowWrite}
          aria-label={t("settings.mcp.writeScopeToggleLabel")}
        />
      </SettingRows>
      <div className="space-y-4 border-t px-4 py-4 md:px-6">
        <form onSubmit={handleCreate} className="flex items-center gap-2">
          <Input
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            placeholder={t("settings.mcp.tokenNamePlaceholder")}
            aria-label={t("settings.tokenNameLabel")}
            maxLength={100}
            className="flex-1"
          />
          <Button
            type="submit"
            variant="outline"
            disabled={creating || !newName.trim()}
          >
            {creating && (
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            )}
            {t("common.create")}
          </Button>
        </form>

        {newToken ? (
          <NewTokenReveal
            token={newToken}
            copied={tokenCopied}
            onCopy={() => void handleCopyToken()}
          />
        ) : null}

        {tokenMsg && (
          <p role="alert" className="text-destructive text-sm">
            {tokenMsg}
          </p>
        )}
      </div>

      {isError ? (
        <div className="border-t px-4 py-4 md:px-6">
          <QueryErrorCard error={error} onRetry={() => void refetch()} />
        </div>
      ) : isLoading ? (
        <div className="border-t px-4 py-4 md:px-6">
          <Skeleton className="h-24 w-full" />
        </div>
      ) : rows.length === 0 ? null : (
        <AccessTable
          rows={rows}
          caption={t("settings.mcp.tokensTitle")}
          columns={tokenColumns(t)}
          showClosedLabel={(count) =>
            t("settings.revokedTokensTitle", { count })
          }
          hideClosedLabel={t("settings.tokenList.hideRevoked")}
          testId="mcp-tokens-table"
          rowTestId="mcp-token-row"
          toggleTestId="mcp-tokens-show-revoked"
        />
      )}
    </SettingsCard>
  );
}

/** The minted token, shown once with its copy button. */
function NewTokenReveal({
  token,
  copied,
  onCopy,
}: {
  token: string;
  copied: boolean;
  onCopy: () => void;
}) {
  const { t } = useTranslations();
  return (
    <div
      className="bg-success/10 rounded-lg p-3 text-sm"
      data-slot="settings-mcp-token-created"
    >
      <p className="text-success mb-1 font-medium">
        {t("settings.tokenCreated")}
      </p>
      <div className="flex items-start gap-2">
        <code className="bg-muted block flex-1 rounded p-2 font-mono text-xs break-all">
          {token}
        </code>
        <Button
          type="button"
          variant="outline"
          size="icon"
          className="shrink-0"
          onClick={onCopy}
          aria-label={t("settings.tokenCopy")}
        >
          {copied ? (
            <Check className="text-success h-3.5 w-3.5" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
        </Button>
      </div>
    </div>
  );
}
