"use client";

import Link from "next/link";
import { Loader2 } from "lucide-react";

import { ActionPair, actionPairButton } from "@/components/ui/action-pair";
import { Button, buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * Where every setup screen ends: the step's own pair, laid out by
 * `ActionPair` like a sheet's footer (two buttons of equal width, the primary
 * on the right). Back and "Finish later" live in the frame's top row, so this
 * row is only ever the step's own pair: "Skip" or "Not now" beside
 * "Continue", "No" beside "Yes", "Later" beside "Add a passkey".
 *
 * On a phone the row holds the bottom edge and the pair fills it; from `md`
 * it sits right under the content, at the right edge.
 *
 * A consent with two answers ("No" / "Yes") is the pair itself.
 */
export interface StepAction {
  label: string;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
  /** Submit the form the row sits in, instead of `onClick`. */
  submit?: boolean;
  /** `data-slot` for tests; defaults per position. */
  slot?: string;
}

export function StepActions({
  secondary,
  primary,
  pending = false,
  describedBy,
}: {
  secondary?: StepAction;
  primary?: StepAction;
  /** A write is in flight: both buttons wait, the primary spins. */
  pending?: boolean;
  /** Id of a line that says why the primary is disabled. */
  describedBy?: string;
}) {
  if (!secondary && !primary) return null;
  return (
    <div
      data-slot="onboarding-step-actions"
      className={cn(
        // Phone: held at the bottom edge, above the home indicator.
        "bg-background sticky bottom-0 z-10 -mx-4 mt-auto px-4 pt-3 pb-[max(var(--safe-area-bottom),1rem)]",
        // Wide: right under the content.
        "md:static md:mx-0 md:mt-8 md:bg-transparent md:p-0",
      )}
    >
      <ActionPair>
        {secondary ? (
          <ActionButton
            action={secondary}
            side="secondary"
            slot={secondary.slot ?? "onboarding-skip"}
            pending={pending}
          />
        ) : null}
        {primary ? (
          <ActionButton
            action={primary}
            side="primary"
            slot={primary.slot ?? "onboarding-next"}
            pending={pending}
            describedBy={describedBy}
          />
        ) : null}
      </ActionPair>
    </div>
  );
}

function ActionButton({
  action,
  side,
  slot,
  pending,
  describedBy,
}: {
  action: StepAction;
  side: "primary" | "secondary";
  slot: string;
  pending: boolean;
  describedBy?: string;
}) {
  const look = actionPairButton("footer", side);
  const spinner = side === "primary";
  if (action.href) {
    return (
      <Link
        href={action.href}
        data-slot={slot}
        className={buttonVariants(look)}
      >
        {action.label}
      </Link>
    );
  }
  return (
    <Button
      type={action.submit ? "submit" : "button"}
      {...look}
      onClick={action.onClick}
      disabled={pending || action.disabled}
      aria-busy={(pending && spinner) || undefined}
      aria-describedby={describedBy}
      data-slot={slot}
    >
      {pending && spinner ? (
        <Loader2
          aria-hidden="true"
          className="size-4 animate-spin motion-reduce:animate-none"
        />
      ) : null}
      {action.label}
    </Button>
  );
}
