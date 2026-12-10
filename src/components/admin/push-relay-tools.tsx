"use client";

import type { ReactNode } from "react";
import { SettingsCardActions } from "@/components/settings/_card-actions";
import { Button } from "@/components/ui/button";
import { ConfirmButton } from "@/components/ui/confirm-button";
import { toastWrittenOutcome } from "@/components/outcome/outcome-toast";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useFormatters, useTranslations } from "@/lib/i18n/context";
import {
  usePushRelayLastTest,
  useRotatePushRelayKey,
  useSendPushRelayTest,
  type PushRelayLastTest,
  type PushRelayTestResult,
} from "./use-push-relay";

/**
 * One line per device of the last test push: when the relay took it and
 * when the device reported opening it, from the delivery ledger, so the
 * answer survives a reload and fills in once the app has synced. A push the
 * relay did not take shows the relay's signed answer from the send, when
 * this page sent it, and the delivery state otherwise.
 */
function TestPushLines({
  test,
  sent,
}: {
  test: PushRelayLastTest | null | undefined;
  sent: PushRelayTestResult | undefined;
}) {
  const { t } = useTranslations();
  const fmt = useFormatters();
  if (sent?.outcome === "no_device") {
    return (
      <ul className="text-sm" data-slot="push-relay-test-result">
        <li>{t("admin.pushRelay.test.noDevice")}</li>
      </ul>
    );
  }
  if (!test || test.results.length === 0) return null;
  return (
    <ul className="text-sm" data-slot="push-relay-test-result">
      {test.results.map((r) => {
        const device = r.model ?? r.deviceId;
        const answer = sent?.results.find((s) => s.deviceId === r.deviceId);
        if (r.acceptedAt) {
          return (
            <li key={r.deviceId} data-opened={r.openedAt ? "true" : "false"}>
              {t("admin.pushRelay.test.delivered", {
                device,
                delivered: fmt.dateTime(r.acceptedAt),
                opened: r.openedAt
                  ? t("admin.pushRelay.test.opened", {
                      time: fmt.dateTime(r.openedAt),
                    })
                  : t("admin.pushRelay.test.notOpened"),
              })}
            </li>
          );
        }
        return (
          <li key={r.deviceId}>
            {answer
              ? t("admin.pushRelay.test.line", {
                  device,
                  answer:
                    answer.relayStatus === 0
                      ? t("admin.pushRelay.test.unsigned")
                      : `${answer.relayStatus} ${answer.relayResult}${answer.relayReason ? ` (${answer.relayReason})` : ""}`,
                  delivery: r.delivery,
                })
              : t("admin.pushRelay.test.pending", {
                  device,
                  delivery: r.delivery,
                })}
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The relay card's action row: "Learn more" on the left, and on a relay that
 * is on, the test push (the admin's manual canary, with the relay's signed
 * answer and the delivery state per device) and the on-demand rotation of
 * the instance key.
 *
 * The row comes last in the card and the answer of the last test push
 * stands above it. Neither tool is the card's primary action (that is the switch), so both
 * are secondary; the rotation asks first, because the relay allows one a day.
 */
export function PushRelayTools({
  offered,
  registered,
  learnMore,
}: {
  offered: boolean;
  registered: boolean;
  learnMore: ReactNode;
}) {
  const { t } = useTranslations();
  const testPush = useSendPushRelayTest();
  const rotateKey = useRotatePushRelayKey();
  const lastTest = usePushRelayLastTest(offered && registered);
  return (
    <>
      {offered && <TestPushLines test={lastTest.data} sent={testPush.data} />}
      <SettingsCardActions leading={learnMore}>
        {offered && (
          <>
            <ConfirmButton
              size="sm"
              slot="push-relay-rotate"
              label={t("admin.pushRelay.rotate.button")}
              title={t("admin.pushRelay.rotate.confirmTitle")}
              body={t("admin.pushRelay.rotate.confirmBody")}
              confirmLabel={t("admin.pushRelay.rotate.button")}
              disabled={!registered}
              pending={rotateKey.isPending}
              onConfirm={() =>
                rotateKey.mutate(undefined, {
                  onSuccess: (r) =>
                    toastWrittenOutcome(
                      r.outcome === "rotated" ? "success" : "failed",
                      t(
                        r.outcome === "rotated"
                          ? "admin.pushRelay.rotate.done"
                          : "admin.pushRelay.rotate.failed",
                      ),
                    ),
                  onError: (failure) =>
                    showErrorToast(t("admin.pushRelay.rotate.failed"), {
                      cause: failure,
                    }),
                })
              }
            />
            <Button
              variant="outline"
              size="sm"
              disabled={testPush.isPending || !registered}
              onClick={() =>
                testPush.mutate(undefined, {
                  onError: (failure) =>
                    showErrorToast(t("admin.pushRelay.test.failed"), {
                      cause: failure,
                    }),
                })
              }
            >
              {t("admin.pushRelay.test.button")}
            </Button>
          </>
        )}
      </SettingsCardActions>
    </>
  );
}
