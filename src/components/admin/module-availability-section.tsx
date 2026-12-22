"use client";

import Link from "next/link";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { ToggleLeft } from "lucide-react";
import { toast } from "sonner";
import { showErrorToast } from "@/lib/errors/error-toast";

import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import { CardQueryBody } from "@/components/settings/_card-query-body";
import { useTranslations } from "@/lib/i18n/context";
import {
  aiInputDependentKeys,
  invalidateKeys,
  queryKeys,
} from "@/lib/query-keys";
import {
  MODULE_KEYS,
  MODULE_REGISTRY,
  SWITCH_OWNED_MODULE_KEYS,
  isCodeDisabledModule,
} from "@/lib/modules/registry";
import type { ModuleKey } from "@/lib/modules/registry";
import { SettingsToggle } from "./_shared";
import { apiGet, apiPatch } from "@/lib/api/api-fetch";
import { localizedApiError } from "@/lib/api/localized-error";
import { SettingRows } from "@/components/ui/setting-row";
import { SwitchRow } from "@/components/ui/switch-row";
import { InlineAction } from "@/components/ui/inline-action";

/**
 * v1.18.0 — operator-side panel for server-wide module availability, the
 * SECOND layer of the two-layer module model. A module turned off here is
 * off for EVERY account regardless of personal preference — mirroring how
 * the assistant master flag sits above the per-user coach opt-out.
 *
 * Core domains (weight, blood pressure, pulse, medications) are NOT module
 * keys and never appear here; the gate keeps them always-on structurally.
 *
 * UX mirrors the assistant-flags card: one row per module, optimistic flip + server confirm via `useMutation`, with a
 * failure toast that reverts by re-invalidating the read query.
 */

type AvailabilityMap = Record<ModuleKey, boolean>;

interface ModuleAvailabilityResponse {
  availability: AvailabilityMap;
}

function useModuleAvailability() {
  return useQuery({
    queryKey: queryKeys.adminModuleAvailability(),
    queryFn: async () => {
      return apiGet<ModuleAvailabilityResponse>(
        "/api/admin/settings/module-availability",
      );
    },
  });
}

function useUpdateModuleAvailability() {
  const client = useQueryClient();
  const { t } = useTranslations();
  return useMutation({
    mutationFn: async (
      patch: Partial<AvailabilityMap>,
    ): Promise<ModuleAvailabilityResponse> => {
      return apiPatch<ModuleAvailabilityResponse>(
        "/api/admin/settings/module-availability",
        patch,
      );
    },
    onSuccess: (data) => {
      client.setQueryData(queryKeys.adminModuleAvailability(), data);
      // The resolved `/api/auth/me` module map depends on this operator
      // layer; bust it so the operator sees the change within the session.
      void invalidateKeys(client, aiInputDependentKeys);
      toast.success(t("common.saved"));
    },
    onError: (err) => {
      showErrorToast(localizedApiError(err, t, "admin.modules.saveError"), {
        cause: err,
      });
      client.invalidateQueries({
        queryKey: queryKeys.adminModuleAvailability(),
      });
    },
  });
}

export function ModuleAvailabilitySection() {
  const { t } = useTranslations();
  const availabilityQuery = useModuleAvailability();
  const mutation = useUpdateModuleAvailability();

  const availability = availabilityQuery.data?.availability;

  return (
    <SettingsCard flush>
      <SettingsCardHeader
        rows
        icon={ToggleLeft}
        title={t("admin.modules.title")}
      />
      <CardQueryBody flush query={availabilityQuery} slot="admin-modules">
        {availability && (
          <SettingRows>
            {MODULE_KEYS
              // A module switched off in code (pending a rebuild) is hard-off
              // server-wide; drop its row so the operator toggle can't mislead.
              .filter((key) => !isCodeDisabledModule(key))
              .map((key) => {
                const def = MODULE_REGISTRY[key];
                // An explicit `false` from the operator layer is the only thing
                // that turns a module off.
                const available = availability[key] !== false;
                // The Coach has one operator switch, on the assistant panel. The
                // row stays so the operator sees its state here, read-only, with
                // the way to the switch that decides it.
                if (SWITCH_OWNED_MODULE_KEYS.includes(key)) {
                  return (
                    <SwitchRow
                      key={key}
                      label={t(def.labelKey)}
                      description={t("admin.modules.coachFollowsSwitch")}
                      checked={available}
                      onCheckedChange={() => {}}
                      disabled
                    >
                      <InlineAction asChild>
                        <Link href="/admin/coach">
                          {t("admin.section.coach.title")}
                        </Link>
                      </InlineAction>
                    </SwitchRow>
                  );
                }
                return (
                  <SettingsToggle
                    key={key}
                    label={t(def.labelKey)}
                    description={t(def.descriptionKey)}
                    checked={available}
                    onCheckedChange={(checked) =>
                      mutation.mutate({
                        [key]: checked,
                      } as Partial<AvailabilityMap>)
                    }
                    disabled={mutation.isPending}
                  />
                );
              })}
          </SettingRows>
        )}
      </CardQueryBody>
    </SettingsCard>
  );
}
