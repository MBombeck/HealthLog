"use client";

import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useTranslations } from "@/lib/i18n/context";

/**
 * The amount of one dose, in the form for a new dose and in the one that
 * corrects a recorded dose.
 */
export function IntakeDoseField({
  id,
  value,
  seed,
  placeholder,
  hint,
  testId,
  onChange,
}: {
  id: string;
  value: string;
  /**
   * The amount the field starts on: the sheet's dirty check reads it to tell
   * an untouched dose from a typed one.
   */
  seed: string;
  placeholder?: string;
  hint?: string;
  testId?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslations();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{t("medications.intakeForm.doseLabel")}</Label>
      <Input
        id={id}
        data-slot="intake-form-dose"
        data-testid={testId}
        value={value}
        data-seed={seed}
        maxLength={50}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        autoComplete="off"
        aria-describedby={hint ? `${id}-hint` : undefined}
      />
      {hint && (
        <p
          id={`${id}-hint`}
          className="text-muted-foreground text-xs"
          data-slot="intake-form-dose-hint"
        >
          {hint}
        </p>
      )}
    </div>
  );
}
