/**
 * Free-text answers for the Telegram bot (local fork).
 *
 * Upstream the bot only understands its own keywords: anything else is
 * silence. Here an unrecognised message is handed to the Coach turn pipeline —
 * the same agentic loop the web app's chat uses (tool-retrieval over labs,
 * metrics, sleep, medication compliance, correlations, then a guarded answer) —
 * and the answer comes back as a Telegram message.
 *
 * The heavy work runs detached from the webhook response: the route has to
 * answer Telegram with 200 quickly, while a Coach turn can take minutes. The
 * caller gets a "⏳" placeholder bubble it can replace with the answer.
 */
import { runCoachTurn } from "@/lib/ai/coach/turn/pipeline";
import { resolveCoachTurnReasoningLevel } from "@/lib/ai/reasoning/controls";
import type { Locale } from "@/lib/i18n/config";
import { prisma } from "@/lib/db";
import { getEvent } from "@/lib/logging/context";
import { editMessageText, sendTelegramMessage } from "@/lib/telegram";
import { envOr } from "@/lib/env";

/** How long a Telegram turn may run before it gives up. */
function agentTimeoutMs(): number {
  const raw = Number(envOr("TELEGRAM_AGENT_TIMEOUT_SECONDS", "600"));
  return Number.isFinite(raw) && raw > 0 ? raw * 1000 : 600_000;
}

/** Telegram refuses messages longer than this; leaves room for HTML tags. */
const TELEGRAM_CHUNK = 3_800;

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/**
 * The Coach answers in Markdown. Telegram renders HTML, so convert the
 * constructs it actually emits (bold, italics, inline code, headings) and
 * leave everything else as escaped text.
 */
export function toTelegramHtml(markdown: string): string {
  let text = escapeHtml(markdown.trim());
  text = text.replace(/^#{1,6}\s*(.+)$/gm, "<b>$1</b>");
  text = text.replace(/\*\*([^*\n]+)\*\*/g, "<b>$1</b>");
  text = text.replace(
    /(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g,
    "$1<i>$2</i>",
  );
  text = text.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  return text;
}

/** Split on line boundaries so no bullet or sentence is cut in half. */
export function splitForTelegram(text: string): string[] {
  if (text.length <= TELEGRAM_CHUNK) return [text];
  const chunks: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    const candidate = current === "" ? line : `${current}\n${line}`;
    if (candidate.length > TELEGRAM_CHUNK) {
      if (current !== "") chunks.push(current);
      current =
        line.length > TELEGRAM_CHUNK ? line.slice(0, TELEGRAM_CHUNK) : line;
    } else {
      current = candidate;
    }
  }
  if (current !== "") chunks.push(current);
  return chunks;
}

interface CoachTurnResult {
  ok: boolean;
  text: string;
  reason?: string;
}

/** Drain the Coach SSE stream and keep the assistant's tokens. */
async function readCoachStream(response: Response): Promise<CoachTurnResult> {
  const contentType = response.headers.get("content-type") ?? "";
  if (!contentType.includes("text/event-stream")) {
    const raw = await response.text();
    try {
      const parsed = JSON.parse(raw) as {
        data?: unknown;
        error?: string | { code?: string; message?: string };
      };
      const reason =
        typeof parsed.error === "string"
          ? parsed.error
          : (parsed.error?.code ?? parsed.error?.message);
      return { ok: false, text: "", reason: reason ?? "no-stream" };
    } catch {
      return { ok: false, text: "", reason: `http ${response.status}` };
    }
  }

  const reader = response.body?.getReader();
  if (!reader) return { ok: false, text: "", reason: "empty-body" };

  const decoder = new TextDecoder();
  let buffer = "";
  let answer = "";
  let failure: string | undefined;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let boundary = buffer.indexOf("\n\n");
    while (boundary !== -1) {
      const frame = buffer.slice(0, boundary);
      buffer = buffer.slice(boundary + 2);
      boundary = buffer.indexOf("\n\n");
      const dataLine = frame
        .split("\n")
        .find((line) => line.startsWith("data:"));
      if (!dataLine) continue;
      const payload = dataLine.slice(5).trim();
      if (!payload) continue;
      try {
        const event = JSON.parse(payload) as {
          type?: string;
          token?: string;
          message?: string;
          code?: string;
        };
        if (event.type === "token" && typeof event.token === "string") {
          answer += event.token;
        } else if (event.type === "error") {
          failure = event.code ?? event.message ?? "coach.error";
        }
      } catch {
        // A partial frame from a heartbeat or a split chunk; ignore.
      }
    }
  }

  if (answer.trim() !== "") return { ok: true, text: answer };
  return { ok: false, text: "", reason: failure ?? "empty-answer" };
}

/** One Coach turn for a Telegram message. */
export async function runTelegramAgentTurn(input: {
  userId: string;
  locale: Locale;
  message: string;
}): Promise<CoachTurnResult> {
  const user = await prisma.user.findUnique({
    where: { id: input.userId },
    select: { coachPrefsJson: true },
  });
  const reasoningLevel = await resolveCoachTurnReasoningLevel(
    user?.coachPrefsJson,
  );

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), agentTimeoutMs());
  try {
    const response = await runCoachTurn({
      userId: input.userId,
      locale: input.locale,
      signal: controller.signal,
      conversationId: undefined,
      message: input.message,
      scope: undefined,
      guidedQuestion: undefined,
      workoutId: undefined,
      followUp: undefined,
      clarification: undefined,
      reasoningLevel,
      // The capability gate already ran in the route for the web surface; on
      // the Telegram surface the turn is the only caller, so a refusal here
      // would only repeat what the provider chain reports itself.
      recheckCapability: async () => null,
    });
    const result = await readCoachStream(response);
    if (!result.ok) {
      getEvent()?.addWarning(`telegram-agent turn failed: ${result.reason}`);
    }
    return result;
  } catch (err) {
    getEvent()?.addWarning(`telegram-agent turn crashed: ${err}`);
    return { ok: false, text: "", reason: String(err) };
  } finally {
    clearTimeout(timeout);
  }
}

const FAILURE_TEXT: Record<string, string> = {
  ru: "Не смог ответить: локальная модель сейчас не отвечает. Попробуйте ещё раз через пару минут.",
  en: "I couldn't answer: the local model isn't responding right now. Try again in a couple of minutes.",
};

/**
 * Answer a free-text message: show a placeholder immediately, run the Coach
 * turn detached from the webhook response, then replace the placeholder with
 * the answer. Never throws — the webhook must stay silent-safe.
 */
export function replyWithAgent(input: {
  userId: string;
  chatId: string;
  botToken: string;
  locale: Locale;
  text: string;
}): void {
  void (async () => {
    const placeholder = await sendTelegramMessage(
      input.botToken,
      input.chatId,
      "⏳ Смотрю ваши данные…",
    );
    const result = await runTelegramAgentTurn({
      userId: input.userId,
      locale: input.locale,
      message: input.text,
    });

    const fallback = FAILURE_TEXT[input.locale.slice(0, 2)] ?? FAILURE_TEXT.en;
    const body = result.ok ? toTelegramHtml(result.text) : fallback;
    const chunks = splitForTelegram(body);

    if (placeholder.ok && placeholder.messageId) {
      const [first, ...rest] = chunks;
      await editMessageText(
        input.botToken,
        input.chatId,
        placeholder.messageId,
        first,
        {
          parseMode: "HTML",
        },
      );
      for (const chunk of rest) {
        await sendTelegramMessage(input.botToken, input.chatId, chunk, {
          parseMode: "HTML",
        });
      }
      return;
    }

    for (const chunk of chunks) {
      await sendTelegramMessage(input.botToken, input.chatId, chunk, {
        parseMode: "HTML",
      });
    }
  })().catch((err) => {
    getEvent()?.addWarning(`telegram-agent reply failed: ${err}`);
  });
}
