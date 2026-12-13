"use client";

import { useState, type ComponentProps } from "react";

import { Button } from "@/components/ui/button";
import {
  MfaLoginStep,
  SignInStepHeader,
} from "@/components/auth/mfa-login-step";
import { saveSsoFactorChoiceAtSignIn } from "@/components/auth/save-sso-factor-choice";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The second-factor step of a sign-in, followed, when the server asks for it
 * after a single sign-on (#2066), by the one question whether the identity
 * provider already asks for a second step. Same props as `MfaLoginStep`.
 */
export function MfaSignInStep(props: ComponentProps<typeof MfaLoginStep>) {
  const [ask, setAsk] = useState(false);
  if (ask) return <SsoFactorChoiceStep onDone={() => props.onSuccess()} />;
  return (
    <MfaLoginStep
      {...props}
      onSuccess={(choice) => (choice ? setAsk(true) : props.onSuccess())}
    />
  );
}

/**
 * The question itself, in the anatomy of the factor step. It is asked once:
 * the server stored "Keep both" (`APP`) when it asked, so that button only
 * finishes the sign-in, and "Yes, ask only there" stores `PROVIDER`. The
 * factor was proved seconds ago, so neither needs a further confirmation.
 */
function SsoFactorChoiceStep({ onDone }: { onDone: () => void }) {
  const { t } = useTranslations();
  const [pending, setPending] = useState(false);

  async function relyOnProvider() {
    setPending(true);
    await saveSsoFactorChoiceAtSignIn("PROVIDER");
    onDone();
  }

  return (
    <div className="space-y-4" data-testid="sso-factor-choice">
      <SignInStepHeader
        title={t("auth.mfa.ssoChoice.title")}
        hint={t("auth.mfa.ssoChoice.consequence")}
      />
      <div className="space-y-3">
        <Button
          type="button"
          data-testid="sso-factor-keep"
          className="w-full"
          size="lg"
          disabled={pending}
          onClick={onDone}
        >
          {t("auth.mfa.ssoChoice.keepBoth")}
        </Button>
        <Button
          type="button"
          data-testid="sso-factor-provider"
          variant="outline"
          className="w-full"
          size="lg"
          disabled={pending}
          onClick={relyOnProvider}
        >
          {t("auth.mfa.ssoChoice.providerOnly")}
        </Button>
      </div>
    </div>
  );
}
