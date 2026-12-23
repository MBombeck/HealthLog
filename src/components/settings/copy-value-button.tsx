"use client";

import { useRef, useState } from "react";
import { Check, Copy } from "lucide-react";

import { Button } from "@/components/ui/button";
import { showErrorToast } from "@/lib/errors/error-toast";
import { useTranslations } from "@/lib/i18n/context";

/**
 * A copy button that answers on itself when it copied (`role="status"`) and
 * with a toast when it could not, as on a plain-http page without a clipboard.
 */
export function CopyValueButton({
  value,
  label,
  testId,
}: {
  value: string;
  /** Names what is copied, for screen readers. */
  label: string;
  testId?: string;
}) {
  const { t } = useTranslations();
  const [state, setState] = useState<"idle" | "copied">("idle");
  const timer = useRef<number | null>(null);

  async function copy() {
    if (timer.current !== null) window.clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState("copied");
    } catch (failure) {
      setState("idle");
      showErrorToast(t("settings.integrationCard.details.copyFailed"), {
        cause: failure,
      });
      return;
    }
    timer.current = window.setTimeout(() => setState("idle"), 2000);
  }

  return (
    <span className="relative inline-flex shrink-0 items-center">
      <Button
        type="button"
        variant="outline"
        size="sm"
        className="min-h-11 sm:min-h-9"
        aria-label={label}
        onClick={() => void copy()}
        data-state={state}
        data-testid={testId}
      >
        {state === "copied" ? (
          <Check className="size-3.5" aria-hidden="true" />
        ) : (
          <Copy className="size-3.5" aria-hidden="true" />
        )}
        {state === "copied" ? t("settings.tokenList.copied") : t("common.copy")}
      </Button>
      <span role="status" className="sr-only">
        {state === "copied" ? t("settings.tokenList.copied") : ""}
      </span>
    </span>
  );
}

/** One value to take along, in a box with its copy button. */
export function CopyValueBox({
  value,
  copyLabel,
  testId,
  copyTestId,
  children = value,
}: {
  value: string;
  copyLabel: string;
  testId: string;
  copyTestId: string;
  /** How the value reads, when not as it is copied. */
  children?: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-2 rounded-lg border px-3 py-2">
      <code
        className="min-w-0 flex-1 font-mono text-sm break-all"
        data-testid={testId}
      >
        {children}
      </code>
      <CopyValueButton value={value} label={copyLabel} testId={copyTestId} />
    </div>
  );
}
