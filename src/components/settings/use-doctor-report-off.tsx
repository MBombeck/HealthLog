"use client";

import type { ReactNode } from "react";
import { useState } from "react";
import { useMutation } from "@tanstack/react-query";

import { ConfirmDialog } from "@/components/ui/confirm-button";
import { CONFIRMS_INLINE } from "@/lib/api/mutation-feedback";
import { useTranslations } from "@/lib/i18n/context";
import { showErrorToast } from "@/lib/errors/error-toast";

/** An answer later than this counts as none. */
const LOOK_TIMEOUT_MS = 10_000;

/**
 * Turning the doctor report off cuts every open share link down to its
 * documents, so while the record has one, the person is asked first. The
 * account's own switch and the guardian's form share this.
 *
 * The look at the links is a mutation, like the write it stands before: it
 * runs offline instead of waiting for the connection, fails at once, and says
 * so with the same toast. Whatever fails, nothing is switched off. The
 * callbacks belong to the mounted switch: an answer that arrives after the
 * page was left does nothing.
 */
export function useDoctorReportOff(
  hasOpenLink: (signal: AbortSignal) => Promise<boolean>,
): {
  /** Runs `turnOff` at once, or after the person has confirmed it. */
  request: (turnOff: () => void) => void;
  /** The links are being looked up. */
  looking: boolean;
  dialog: ReactNode;
} {
  const { t } = useTranslations();
  const [turnOff, setTurnOff] = useState<(() => void) | null>(null);
  const look = useMutation({
    // It writes nothing: the question or the write behind it answers.
    meta: CONFIRMS_INLINE,
    mutationFn: () => hasOpenLink(AbortSignal.timeout(LOOK_TIMEOUT_MS)),
    onError: (err) => showErrorToast(t("common.saveFailed"), { cause: err }),
  });
  return {
    request: (run) =>
      look.mutate(undefined, {
        onSuccess: (open) => (open ? setTurnOff(() => run) : run()),
      }),
    looking: look.isPending,
    dialog: (
      <ConfirmDialog
        open={turnOff !== null}
        onOpenChange={(open) => {
          if (!open) setTurnOff(null);
        }}
        title={t("settings.sections.modules.doctorReportOff.title")}
        body={t("settings.sections.modules.doctorReportOff.body")}
        confirmLabel={t("settings.sections.modules.doctorReportOff.confirm")}
        onConfirm={() => turnOff?.()}
        slot="doctor-report-off"
      />
    ),
  };
}
