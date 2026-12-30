"use client";

import { LayoutDashboard, Loader2 } from "lucide-react";

import { QueryErrorRow } from "@/components/ui/query-error-row";
import { ArrangeActions } from "@/components/settings/_arrange-actions";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { SettingsCard } from "@/components/settings/settings-card";
import { useMounted } from "@/hooks/use-mounted";
import { useTranslations } from "@/lib/i18n/context";

import { HeroRingPicker } from "./dashboard-layout/hero-ring-picker";
import { HeroSettingsFieldset } from "./dashboard-layout/hero-settings-fieldset";
import { useDashboardLayoutDraft } from "./dashboard-layout/use-dashboard-layout-draft";
import {
  NativeWidgetList,
  WebWidgetList,
} from "./dashboard-layout/widget-lists";

/**
 * Settings → Dashboard: the top card's settings, the score rings, the widget
 * list (a tile and a chart switch per widget, order by arrows or drag), the
 * native-only widgets, and save / cancel / reset. The draft and its writes live in
 * `./dashboard-layout/`.
 */
export function DashboardLayoutSection({ id }: { id: string }) {
  const { t } = useTranslations();
  // The "Today highlights" fieldset below is gated on `layout`,
  // which can be truthy on the very first client render whenever a
  // returning visitor's browser already has a warm, offline-persisted
  // `dashboardWidgets` cache (queryKeys.dashboardWidgets() sits in
  // PERSIST_ALLOWLIST_HEADS). The static build has no session, so
  // `layout` is always null in the server HTML — a warm cache then
  // diverges the very first client paint from that HTML (React #418).
  // `useMounted()` forces the fieldset's presence check to agree with
  // the server on the hydrating render (both false), the same pattern
  // `LayoutModuleGate` already uses for the same class of mismatch.
  const hydrated = useMounted();
  const draft = useDashboardLayoutDraft();
  const { isLoading, layout, setDraft, dirty, saveMutation, resetMutation } =
    draft;

  return (
    <SettingsCard id={id} className="scroll-mt-28">
      <SettingsCardHeader
        icon={LayoutDashboard}
        title={t("dashboard.customizeTitle")}
      />
      {hydrated && layout && (
        <HeroSettingsFieldset layout={layout} draft={draft} />
      )}
      {hydrated && layout && <HeroRingPicker layout={layout} draft={draft} />}

      {draft.read.isError && !layout ? (
        <QueryErrorRow
          inset
          error={draft.read.error}
          onRetry={() => void draft.read.refetch()}
        />
      ) : isLoading || !layout ? (
        <div className="text-muted-foreground flex items-center gap-2 text-sm">
          <Loader2 className="h-4 w-4 animate-spin motion-reduce:animate-none" />
          {t("common.loading")}
        </div>
      ) : (
        <div className="space-y-4">
          <WebWidgetList layout={layout} draft={draft} />
          <NativeWidgetList layout={layout} draft={draft} />
        </div>
      )}

      <ArrangeActions
        dirty={dirty}
        saving={saveMutation.isPending}
        onSave={() => layout && saveMutation.mutate(layout)}
        onCancel={() => setDraft(null)}
        saveDisabled={draft.heroRingsPending !== null}
        saveSlot="settings-dashboard-layout-save"
        reset={{
          slot: "settings-dashboard-layout-reset",
          label: t("dashboard.layoutReset"),
          onReset: () => resetMutation.mutate(),
          pending: resetMutation.isPending,
          confirm: {
            title: t("dashboard.layoutResetTitle"),
            body: t("dashboard.layoutResetBody"),
            confirmLabel: t("dashboard.layoutResetConfirm"),
          },
        }}
      />
    </SettingsCard>
  );
}
