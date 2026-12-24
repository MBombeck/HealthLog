"use client";

/**
 * v1.22 — Settings → AI "Your context: reminders" panel.
 *
 * The user-facing ledger for the durable "remind me about X" memory the Coach
 * captures inline (the `---REMEMBER---` sentinel) and the sweep resurfaces. The
 * due / surfaced reminders stand first (the in-app surface of the sweep
 * output); every row carries its lifecycle controls in one menu, so the user
 * stays in control of their stored memory:
 *
 *   GET    /api/coach/reminders                 → { data: { reminders: [...] } }
 *   PATCH  /api/coach/reminders/{id} {status}   → confirm / done / dismiss
 *   DELETE /api/coach/reminders/{id}            → { data: { deleted } }
 *
 * Reads unwrap `(await res.json()).data`; every key routes through
 * `queryKeys.coachReminders()` so a mutation invalidates the list.
 *
 * v1.39 — never gated on the Coach. A reminder is the person's own record, like
 * the stored facts and conversations: the list and delete routes ask no Coach
 * gate, so the card stays readable and every reminder stays deletable while the
 * Coach is unavailable for any reason. Keeping, resolving or dismissing one is
 * Coach use (the PATCH route refuses it then), so those controls are not
 * offered in that state. Settings → Coach always mounts this card; Settings → AI
 * mounts it through `<StoredCoachMemory>` with `hideWhenEmpty`.
 */
import { useMemo } from "react";
import { BellRing, Check, X } from "lucide-react";

import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { QueryErrorRow } from "@/components/ui/query-error-row";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { AccessRowMenu } from "@/components/settings/access-table";
import { formatInstant } from "@/lib/i18n/relative-time";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import { useAiCapability } from "@/hooks/use-ai-capability";
import { planMetricLabel } from "@/lib/ai/coach/plan-metric";
import {
  useCoachReminders,
  useCoachReminderMutations,
  type CoachReminderDTO,
} from "@/hooks/use-coach-reminders";

const DUE_STATUSES = new Set(["due", "surfaced"]);

export function CoachRemindersSection({
  isAuthenticated,
  hideWhenEmpty = false,
}: {
  isAuthenticated: boolean;
  /** Render nothing while there are no stored reminders (the Coach-off mount). */
  hideWhenEmpty?: boolean;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  // Unavailable (including the loading frame) means read-only: the lifecycle
  // controls appear only once the account says the Coach can be used.
  const readOnly = !useAiCapability("coach").available;
  const query = useCoachReminders({ enabled: isAuthenticated });
  const { setStatus, remove } = useCoachReminderMutations();

  // What is due stands first; the row's status says so.
  const reminders = useMemo(() => {
    const all = query.data ?? [];
    return [
      ...all.filter((r) => DUE_STATUSES.has(r.status)),
      ...all.filter((r) => !DUE_STATUSES.has(r.status)),
    ];
  }, [query.data]);

  const pendingId =
    (setStatus.isPending && setStatus.variables?.id) ||
    (remove.isPending && remove.variables) ||
    null;

  const row = (r: CoachReminderDTO) => {
    const busy = pendingId === r.id;
    const isProposed = r.status === "proposed";
    return (
      <li
        key={r.id}
        data-testid="settings-coach-reminder"
        data-status={r.status}
        className="flex items-start justify-between gap-3 py-2"
      >
        <div className="min-w-0">
          <p className="text-sm break-words">{r.note}</p>
          <div className="text-muted-foreground mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            {r.metric && <span>{planMetricLabel(r.metric, t)}</span>}
            {r.dueAt && (
              <span>
                {t("settings.ai.coachReminders.duePrefix", {
                  when: formatInstant(r.dueAt, t, fmt),
                })}
              </span>
            )}
            <span>{t(`settings.ai.coachReminders.status.${r.status}`)}</span>
          </div>
        </div>
        <AccessRowMenu
          label={t("settings.tokenList.menuLabel", { name: r.note })}
          slot="settings-coach-reminder"
          revoke={{
            label: t("settings.ai.coachReminders.deleteConfirmAction"),
            title: t("settings.ai.coachReminders.deleteConfirmTitle"),
            body: t("settings.ai.coachReminders.deleteConfirmBody"),
            pending: busy,
            onConfirm: () => remove.mutate(r.id),
          }}
        >
          {!readOnly && r.status === "proposed" ? (
            <DropdownMenuItem
              disabled={busy}
              data-testid="settings-coach-reminder-confirm"
              onSelect={() => setStatus.mutate({ id: r.id, status: "active" })}
            >
              <BellRing aria-hidden="true" />
              {t("settings.ai.coachReminders.confirm")}
            </DropdownMenuItem>
          ) : null}
          {!readOnly && r.status !== "done" ? (
            <DropdownMenuItem
              disabled={busy}
              data-testid="settings-coach-reminder-done"
              onSelect={() => setStatus.mutate({ id: r.id, status: "done" })}
            >
              <Check aria-hidden="true" />
              {t("settings.ai.coachReminders.markDone")}
            </DropdownMenuItem>
          ) : null}
          {!readOnly && DUE_STATUSES.has(r.status) ? (
            <DropdownMenuItem
              disabled={busy}
              data-testid="settings-coach-reminder-dismiss"
              onSelect={() =>
                setStatus.mutate({ id: r.id, status: "dismissed" })
              }
            >
              <X aria-hidden="true" />
              {t("settings.ai.coachReminders.dismiss")}
            </DropdownMenuItem>
          ) : null}
        </AccessRowMenu>
      </li>
    );
  };

  // A failed read is not an empty one: it shows its error (UI standards §6).
  if (hideWhenEmpty && query.isPending) return null;
  // No reminder: no card (`src/lib/data/shown.ts`).
  if (query.isSuccess && reminders.length === 0) return null;

  return (
    <SettingsCard
      as="section"
      aria-labelledby="settings-ai-coach-reminders-title"
      data-testid="settings-coach-reminders-card"
    >
      <SettingsCardHeader
        icon={BellRing}
        titleId="settings-ai-coach-reminders-title"
        title={t("settings.ai.coachReminders.title")}
      />
      {readOnly ? (
        <p className="text-sm" data-slot="coach-reminders-detail">
          {t("settings.ai.coachReminders.readOnlyNote")}
        </p>
      ) : null}

      {query.isError && (
        <QueryErrorRow
          inset
          error={query.error}
          message={t("settings.ai.coachReminders.loadError")}
          onRetry={() => query.refetch()}
        />
      )}

      {reminders.length === 0 ? null : (
        <ul className="divide-border/70 divide-y">{reminders.map(row)}</ul>
      )}
    </SettingsCard>
  );
}
