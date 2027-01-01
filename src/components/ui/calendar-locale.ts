import type { DayPickerLocale } from "react-day-picker";
import { de } from "react-day-picker/locale/de";
import { enUS } from "react-day-picker/locale/en-US";
import { es } from "react-day-picker/locale/es";
import { fr } from "react-day-picker/locale/fr";
import { it } from "react-day-picker/locale/it";
import { ko } from "react-day-picker/locale/ko";
import { nl } from "react-day-picker/locale/nl";
import { pl } from "react-day-picker/locale/pl";
import { ptBR } from "react-day-picker/locale/pt-BR";
import { ru } from "react-day-picker/locale/ru";
import { tr } from "react-day-picker/locale/tr";
import { zhCN } from "react-day-picker/locale/zh-CN";

import type { Locale } from "@/lib/i18n/config";

/**
 * Map the app locale to the calendar's: month and weekday names, and what a
 * screen reader hears on the buttons ("next month", "today", "selected"),
 * which only react-day-picker's own locales carry; the plain date-fns ones
 * leave those in English. Defaults to enUS for anything unmapped. Imported
 * only by the calendars, which load on demand, so the locales never ride a
 * page's first load.
 */
export function resolveCalendarLocale(locale: Locale): DayPickerLocale {
  switch (locale) {
    case "de":
      return de;
    case "es":
      return es;
    case "fr":
      return fr;
    case "it":
      return it;
    case "pl":
      return pl;
    case "ko":
      return ko;
    case "nl":
      return nl;
    case "pt-BR":
      return ptBR;
    case "ru":
      return ru;
    case "zh-CN":
      return zhCN;
    case "tr":
      return tr;
    default:
      return enUS;
  }
}
