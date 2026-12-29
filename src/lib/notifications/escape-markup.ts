/**
 * Plain text for a receiver that reads markup: Telegram's HTML mode and
 * Slack's `text`, which both ask for exactly these three characters. A
 * notification's title and message are plain text up to here, so each sender
 * that needs this escapes once, and nobody before it does.
 */
export function escapeMarkup(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}
