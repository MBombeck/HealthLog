/**
 * The emergency card as one self-contained HTML file (v1.49): the offline
 * copy the owner saves to their phone, and the page behind the QR code.
 *
 * The app's own pages never work without a connection on purpose: a
 * signed-in page is never cached, so a lost phone does not hand out a
 * record (`public/sw.js`). The card is the one thing worth carrying offline,
 * so it leaves as a file the owner chooses to keep: inline styles, no
 * script, no external request, every value HTML-escaped. It opens from the
 * Files app or a home-screen bookmark with no network, and it holds what it
 * held on the day it was saved, which the file says.
 */
import type { EmergencyCardView } from "./card-data";
import {
  cardLineSegments,
  emergencyCardRows,
  formatCardDay,
  splitCardTitle,
  type EmergencyCardRow,
  type Translate,
} from "./rows";

const ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

const STYLE =
  ":root{color-scheme:light dark;--bg:#ffffff;--fg:#1f2030;--muted:#5b5e78;--line:#d9d9e3;--accent:#b4231e}" +
  "@media (prefers-color-scheme:dark){:root{--bg:#1f2030;--fg:#f8f8f2;--muted:#a4a9c9;--line:#3a3c4e;--accent:#ff8a80}}" +
  "body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.45 system-ui,-apple-system,sans-serif}" +
  "main{max-width:36rem;margin:0 auto;padding:16px}" +
  "h1{margin:0 0 4px;font-size:1.5rem;color:var(--accent)}" +
  "h2{margin:0 0 8px;font-size:1.25rem;overflow-wrap:anywhere}" +
  "p{margin:0 0 12px;color:var(--muted);font-size:.875rem}" +
  "dl{margin:0}div.row{padding:12px 0;border-top:1px solid var(--line)}" +
  "dt{font-size:.75rem;font-weight:600;letter-spacing:.04em;text-transform:uppercase;color:var(--muted)}" +
  "dd{margin:4px 0 0;overflow-wrap:anywhere;white-space:pre-line}dd.strong{font-weight:700;font-size:1.0625rem}" +
  "a{display:inline-block;padding:10px 0;color:inherit;text-underline-offset:4px}";

function documentHtml(locale: string, title: string, body: string): string {
  const lang = escapeHtml(locale);
  return (
    `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">' +
    '<meta name="robots" content="noindex,nofollow">' +
    '<meta name="referrer" content="no-referrer">' +
    // The numbers to call are links already; a phone's own guess would turn
    // a birth date or a dose into one more.
    '<meta name="format-detection" content="telephone=no">' +
    `<title>${escapeHtml(title)}</title><style>${STYLE}</style></head>` +
    `<body><main>${body}</main></body></html>`
  );
}

/** One line, each phone number in it a link that calls. */
function lineHtml(row: EmergencyCardRow, line: string): string {
  return cardLineSegments(row, line)
    .map(({ text, dial }) =>
      dial
        ? `<a href="tel:${escapeHtml(dial)}">${escapeHtml(text)}</a>`
        : escapeHtml(text),
    )
    .join("");
}

function cardHtml(
  view: EmergencyCardView,
  t: Translate,
  locale: string,
  note: string,
): string {
  const { title, rows: items } = splitCardTitle(
    emergencyCardRows(view, t, locale),
  );
  const rows = items
    .map(
      (row) =>
        `<div class="row"><dt>${escapeHtml(row.label)}</dt>${row.lines
          .map(
            (line) =>
              `<dd${row.emphasise ? ' class="strong"' : ""}>${lineHtml(row, line)}</dd>`,
          )
          .join("")}</div>`,
    )
    .join("");
  return documentHtml(
    locale,
    t("emergencyCard.title"),
    `<h1>${escapeHtml(t("emergencyCard.title"))}</h1>` +
      (title ? `<h2>${escapeHtml(title)}</h2>` : "") +
      `<p>${escapeHtml(t("emergencyCard.subtitle"))}</p>` +
      `<p>${escapeHtml(note)}</p>` +
      `<dl>${rows}</dl>`,
  );
}

/** The offline copy: says the day it was saved. */
export function buildOfflineCardHtml(
  view: EmergencyCardView,
  t: Translate,
  locale: string,
): string {
  return cardHtml(
    view,
    t,
    locale,
    t("emergencyCard.savedOn", { date: formatCardDay(locale, view.asOf) }),
  );
}

/**
 * The page behind the QR code (`/e/<token>`), the same document as the
 * offline copy: no script, no app shell, so nothing registers a service
 * worker on a stranger's phone, and the colours follow the phone's own light
 * or dark setting. The note says how long the link works.
 */
export function buildLinkCardHtml(
  view: EmergencyCardView,
  t: Translate,
  locale: string,
  expiresOn: string | null,
): string {
  return cardHtml(
    view,
    t,
    locale,
    expiresOn
      ? t("emergencyCard.link.validUntil", {
          date: formatCardDay(locale, expiresOn),
        })
      : t("emergencyCard.link.readOnly"),
  );
}
