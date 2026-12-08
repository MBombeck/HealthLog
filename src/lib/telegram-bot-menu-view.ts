import { envValue } from "@/lib/env";
import { foldForMatch } from "@/lib/i18n/fold-for-match";
import type { Locale } from "@/lib/i18n/config";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import type { TelegramInlineKeyboard, TelegramReplyKeyboard } from "@/lib/telegram";
import type { MenuView } from "@/lib/telegram-bot-menu";
/** The menu sections a reply-keyboard label or slash command can open. */
export type MenuSection =
  | "main"
  | "today"
  | "meds"
  | "adherence"
  | "labs"
  | "mood"
  | "help";

import {
  adherenceView,
  helpView,
  labsView,
  mainMenu,
  medsView,
  moodView,
  todayView,
} from "@/lib/telegram-bot-menu";

/**
 * The Mini App origin, or null when this install cannot host one: Telegram
 * only opens `web_app` buttons over public HTTPS, and silently does nothing on
 * a plain-http self-host. Null drops the button instead of dangling.
 */
function publicWebAppUrl(): string | null {
  const raw = envValue("APP_URL") ?? envValue("NEXT_PUBLIC_APP_URL");
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "https:") return null;
    if (["localhost", "127.0.0.1", "::1"].includes(url.hostname)) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Reply-keyboard labels, in the order they are laid out. */
const REPLY_MENU_ENTRIES: { key: string; section: MenuSection }[] = [
  { key: "telegram.menuToday", section: "today" },
  { key: "telegram.menuMeds", section: "meds" },
  { key: "telegram.menuAdherence", section: "adherence" },
  { key: "telegram.menuLabs", section: "labs" },
  { key: "telegram.menuMood", section: "mood" },
  { key: "telegram.menuHelp", section: "help" },
];

/** Slash commands open a section directly; the command name carries no slash. */
export const SLASH_PREFIX = "/";

export const SLASH_MENU: Record<string, MenuSection> = {
  menu: "main",
  today: "today",
  meds: "meds",
  stats: "adherence",
  labs: "labs",
  mood: "mood",
  app: "main",
  help: "help",
};

export function replyKeyboardFor(locale: Locale): TelegramReplyKeyboard {
  const { t } = getServerTranslator(locale);
  return {
    keyboard: [
      [{ text: t("telegram.menuToday") }, { text: t("telegram.menuMeds") }],
      [{ text: t("telegram.menuAdherence") }, { text: t("telegram.menuLabs") }],
      [{ text: t("telegram.menuMood") }, { text: t("telegram.menuHelp") }],
    ],
    resize_keyboard: true,
    is_persistent: true,
  };
}

/** A tapped reply-keyboard label, folded like every other bare-word match. */
export function resolveMenuText(text: string, locale: Locale): MenuSection | null {
  const folded = foldForMatch(text);
  if (!folded) return null;
  const { t } = getServerTranslator(locale);
  for (const entry of REPLY_MENU_ENTRIES) {
    if (foldForMatch(t(entry.key)) === folded) return entry.section;
  }
  return null;
}

export async function renderMenuSection(
  section: MenuSection,
  user: { id: string; timezone: string | null },
  locale: Locale,
): Promise<MenuView> {
  const webAppUrl = publicWebAppUrl();
  switch (section) {
    case "today":
      return todayView(user.id, user.timezone, locale);
    case "meds":
      return medsView(user.id, locale);
    case "adherence":
      return adherenceView(user.id, locale);
    case "labs":
      return labsView(user.id, user.timezone, locale);
    case "mood":
      return moodView(locale);
    case "help":
      return helpView(locale, webAppUrl);
    case "main":
    default:
      return mainMenu(locale, webAppUrl);
  }
}

export type { TelegramInlineKeyboard };
