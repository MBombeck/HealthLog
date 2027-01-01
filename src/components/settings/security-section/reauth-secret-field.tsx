"use client";

import { Input } from "@/components/ui/input";
import { useTranslations } from "@/lib/i18n/context";
import { onEnterKey } from "@/lib/keyboard/text-entry";

import type { ReauthMethod } from "./existing-factor-reauth-dialog";

/**
 * The one field of a re-proof dialog: the password, or the code of the
 * authenticator app. Nothing for a method that is proven elsewhere (a
 * passkey, the identity provider). Enter confirms, as the button does.
 */
export function ReauthSecretField({
  method,
  value,
  onChange,
  onSubmit,
}: {
  method: ReauthMethod;
  value: string;
  onChange: (value: string) => void;
  /** Called on Enter in a field that is not empty. */
  onSubmit: () => void;
}) {
  const { t } = useTranslations();
  const shared = {
    value,
    autoFocus: true,
    onKeyDown: onEnterKey(() => {
      if (value.length > 0) onSubmit();
    }),
  };
  if (method === "password") {
    return (
      <Input
        {...shared}
        type="password"
        data-testid="factor-reauth-password"
        autoComplete="current-password"
        onChange={(event) => onChange(event.target.value)}
        placeholder={t("settings.passkeyReauth.currentPassword")}
        aria-label={t("settings.passkeyReauth.currentPassword")}
      />
    );
  }
  if (method === "totp") {
    return (
      <Input
        {...shared}
        type="text"
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        onChange={(event) => onChange(event.target.value.replace(/\D/g, ""))}
        placeholder={t("settings.passkeyReauth.authenticatorPlaceholder")}
        aria-label={t("settings.passkeyReauth.authenticatorCode")}
      />
    );
  }
  return null;
}
