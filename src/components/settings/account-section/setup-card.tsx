"use client";

import { useRouter } from "next/navigation";
import { showErrorToast } from "@/lib/errors/error-toast";
import { ListChecks, Loader2, ServerCog } from "lucide-react";

import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";

import { Button } from "@/components/ui/button";
import { ListItem } from "@/components/ui/list-row";
import { RowValue } from "@/components/ui/row-value";
import { SettingsCard } from "@/components/settings/settings-card";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { SettingsCardHeader } from "@/components/settings/_card-header";
import {
  isSettled,
  PERSON_TASK_ROWS,
  personTaskHref,
  SetupTaskList,
  SetupTaskRow,
} from "@/components/onboarding/setup-task-rows";
import { useOnboardingRestart } from "@/components/onboarding/use-onboarding-flow";
import {
  useSetupCardDismissal,
  useSetupState,
} from "@/components/onboarding/use-setup-state";
import { useAuth } from "@/hooks/use-auth";
import { localizedApiError } from "@/lib/api/localized-error";
import { useTranslations } from "@/lib/i18n/context";

/**
 * Settings › Account › Setup.
 *
 * The same rows the dashboard's setup card lists, always, whether or not the
 * card is hidden, each leading to where it is done; an admin finds the
 * server's own rows behind the last one. "Show on the dashboard again" brings back
 * a hidden card, and "Set up again" asks the questions once more through the
 * restart route, which keeps the answers as prefill and writes no module
 * state.
 */
export function SetupCard() {
  const { t } = useTranslations();
  const router = useRouter();
  const { user } = useAuth();
  const restart = useOnboardingRestart();
  const setup = useSetupState();
  const dismissal = useSetupCardDismissal();
  const person = setup.data?.person;
  const isAdmin = user?.role === "ADMIN";
  const server = setup.data?.instance?.tasks ?? [];
  const serverSettled = server.filter(isSettled).length;

  async function setUpAgain() {
    if (restart.isPending) return;
    try {
      await restart.mutateAsync();
      router.push("/onboarding/who");
    } catch (err) {
      showErrorToast(localizedApiError(err, t, "onboarding.errorGeneric"), {
        cause: err,
      });
    }
  }

  async function showOnDashboard() {
    // Something was hidden and is back: a written outcome. Nothing was
    // hidden: an empty one, there was nothing to bring back.
    if (!person?.planned || !person.cardDismissed) {
      toastWrittenOutcome("empty", t("settings.setup.checklistNothingHidden"));
      return;
    }
    try {
      await dismissal.mutateAsync(false);
    } catch (err) {
      showErrorToast(localizedApiError(err, t, "onboarding.errorGeneric"), {
        cause: err,
      });
      return;
    }
    toastWrittenOutcome("success", t("settings.setup.checklistShown"));
  }

  return (
    <SettingsCard data-slot="settings-setup-card">
      <SettingsCardHeader icon={ListChecks} title={t("settings.setup.title")} />
      {(person && person.tasks.length > 0) || isAdmin ? (
        <SetupTaskList
          className="border-border -mx-4 border-y md:-mx-6"
          data-slot="settings-setup-tasks"
        >
          {person?.tasks.map((task) => {
            const row = PERSON_TASK_ROWS[task.id];
            return (
              <SetupTaskRow
                key={task.id}
                task={task}
                kind="person"
                href={personTaskHref(task)}
                Icon={row.Icon}
              />
            );
          })}
          {isAdmin ? (
            <ListItem
              data-slot="settings-setup-server"
              icon={
                <ServerCog
                  aria-hidden="true"
                  className="text-foreground size-5"
                />
              }
              title={t("setup.admin.link")}
              trailing={
                server.length > 0 ? (
                  <RowValue
                    className={
                      serverSettled < server.length
                        ? "text-muted-foreground"
                        : "text-foreground"
                    }
                  >
                    {serverSettled < server.length
                      ? t("setup.values.count", {
                          done: serverSettled,
                          total: server.length,
                        })
                      : t("setup.values.done")}
                  </RowValue>
                ) : null
              }
              href="/admin/setup"
            />
          ) : null}
        </SetupTaskList>
      ) : null}
      <SettingsCardActions>
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => void showOnDashboard()}
          disabled={dismissal.isPending}
          data-slot="settings-show-checklist"
        >
          {t("settings.setup.showChecklist")}
        </Button>
        <Button
          type="button"
          size="sm"
          onClick={setUpAgain}
          disabled={restart.isPending}
          data-slot="settings-set-up-again"
        >
          {restart.isPending ? (
            <Loader2
              aria-hidden="true"
              className="size-4 animate-spin motion-reduce:animate-none"
            />
          ) : null}
          {t("settings.setup.setUpAgain")}
        </Button>
      </SettingsCardActions>
    </SettingsCard>
  );
}
