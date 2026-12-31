"use client";

import { THEME_OPTIONS } from "@/components/layout/theme-choice";
import { useTheme } from "@/components/theme-provider";
import { Segmented } from "@/components/ui/segmented";
import { useTranslations } from "@/lib/i18n/context";

/** The same choice as a segmented row, for Settings > Profile & display > Display. */
export function ThemeSegmented() {
  const { theme, setTheme } = useTheme();
  const { t } = useTranslations();
  return (
    <Segmented
      mode="toggle"
      slot="theme-choice"
      label={t("nav.theme")}
      value={theme}
      onChange={setTheme}
      options={THEME_OPTIONS.map(({ value, icon, labelKey }) => ({
        value,
        icon,
        label: t(labelKey),
      }))}
    />
  );
}
