/**
 * The fixed answers with the emergency number and the helplines of
 * `crisis-resources.ts`. They ask no model.
 *
 *   - A message that says plainly its writer may hurt themselves
 *     (`mentionsCrisis`) always gets one. The route answers and keeps both
 *     messages in the thread; when it cannot (AI switched off or without
 *     consent, no provider, a spent limit, an unreadable document, a failed
 *     write), or when the writer has somebody else's record open, the same
 *     text goes out unsaved.
 *   - A message that only sounds near it (`soundsDistressed`) is the model's
 *     to answer. When no model can, not even to the end of its reply, the
 *     helplines stand under the usual sentence for that failure, unsaved.
 *
 * Every chat route runs inside `withCrisisReply()`. Only a caller who
 * is not signed in is turned away.
 *
 * Neither answer is logged, audited or passed on: that it was shown says as
 * much about the person as the message does.
 */
import type { NextRequest } from "next/server";

import { coachErrorSentence } from "@/lib/ai/coach/error-sentence";
import { AiUnavailableError } from "@/lib/ai/capabilities/refusal";
import { ConsentRequiredError } from "@/lib/ai/consent-guard";
import { HttpError } from "@/lib/api-handler";
import { readActingCarrier } from "@/lib/auth/guards/acting";
import { authenticateCaller } from "@/lib/auth/guards/caller";
import { readBodyCapped } from "@/lib/http/read-capped";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { getEvent } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { crisisResourcesForLocale } from "@/lib/mental-health/crisis-resources";
import { createSseStream, type SseController } from "@/lib/sse/create-stream";

import { mentionsCrisis, soundsDistressed } from "./language";

/** The chat routes' own body ceiling. */
const MAX_BODY_BYTES = 64 * 1024;

/**
 * The tag that decides the country of the numbers: the one an app sends or
 * the account stores, as long as it is the language of the reply. It names a
 * country only when it carries a region ("de-AT", "zh-Hans-CN"); a bare "en"
 * gets the numbers `crisis-resources.ts` holds for the language. A browser's
 * `Accept-Language` is not asked, since "en-US" is its default far outside
 * the United States.
 */
function regionTag(
  request: Pick<Request, "headers">,
  locale: Locale,
  userLocale: string | null | undefined,
): string {
  const bearer = /^bearer\s/i.test(request.headers.get("authorization") ?? "");
  const sent = bearer
    ? request.headers.get("accept-language")?.split(/[,;]/)[0]?.trim()
    : null;
  const language = (tag: string) => tag.toLowerCase().split(/[-_]/)[0];
  return (
    [sent, userLocale].find(
      (tag) => tag && language(tag) === language(locale),
    ) ?? locale
  );
}

interface Reader {
  request: Pick<Request, "headers">;
  locale: Locale;
  userLocale: string | null | undefined;
}

/** "Please talk to someone", the emergency number and the helplines. */
function helplines(reader: Reader): string[] {
  const { t } = getServerTranslator(reader.locale);
  const { emergencyNumber, resources } = crisisResourcesForLocale(
    regionTag(reader.request, reader.locale, reader.userLocale),
  );
  return [
    t("coach.crisis.talk"),
    t("mentalHealth.crisis.ifDanger", { emergency: emergencyNumber }),
    t("mentalHealth.crisis.resourcesTitle"),
    ...resources.map(
      ({ id, contacts }) =>
        `${t(`mentalHealth.crisisResource.${id}.name`)}\n${contacts.join(", ")}`,
    ),
  ];
}

/** The answer to a plain crisis, as plain text in the reader's language. */
export function crisisReply(reader: Reader): string {
  const { t } = getServerTranslator(reader.locale);
  return [t("coach.crisis.heard"), ...helplines(reader)].join("\n\n");
}

const answered = new WeakSet<Response>();

/** Marks the stream a route answered a crisis with. */
export function asCrisisReply(response: Response): Response {
  answered.add(response);
  return response;
}

interface ChatBody {
  message: string;
  locale?: unknown;
}

/** The body of a message in crisis or distress, or null for every other. */
async function distressBody(request: NextRequest): Promise<ChatBody | null> {
  try {
    const read = await readBodyCapped(request.clone(), MAX_BODY_BYTES);
    if (!read.ok) return null;
    const body = JSON.parse(read.text);
    return typeof body?.message === "string" && soundsDistressed(body.message)
      ? body
      : null;
  } catch {
    // Not a readable body: the route says so itself.
    return null;
  }
}

const encode = (text: string) => new TextEncoder().encode(text);

/**
 * Sends `text` as an answer that is kept in no thread. `done` names none: a
 * client would hold on to an empty or foreign id and send it back.
 */
function sendUnsaved(controller: SseController, text: string) {
  for (const event of [{ type: "token", token: text }, { type: "done" }]) {
    controller.enqueue(encode(`data: ${JSON.stringify(event)}\n\n`));
  }
}

function unsavedReply(text: string): Response {
  return new Response(
    createSseStream((controller) => sendUnsaved(controller, text)),
    {
      status: 200,
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
      },
    },
  );
}

/** The error code of a stream that broke off without naming one. */
const BROKEN_OFF = "coach.stream";

/**
 * The code of a refusal that means "no model can answer", or null for one
 * that is about the request itself (a bad body, a missing conversation).
 */
async function refusalCode(response: Response): Promise<string | null> {
  const { status } = response;
  const { meta } = await response
    .clone()
    .json()
    .catch(() => ({}));
  const about = status === 403 || status === 429 || status >= 500;
  return about || meta?.capability ? (meta?.errorCode ?? BROKEN_OFF) : null;
}

function thrownCode(error: unknown): string | null {
  if (error instanceof AiUnavailableError) return error.meta.errorCode;
  if (error instanceof ConsentRequiredError) return error.errorCode;
  if (error instanceof HttpError && error.statusCode < 500) return null;
  getEvent()?.setError(
    error instanceof Error ? error : new Error("Unknown chat route error"),
  );
  return BROKEN_OFF;
}

/**
 * The route's stream, passed on frame by frame. An `error` frame, or an end
 * without `done`, is replaced by the fixed text.
 */
function guardStream(
  response: Response,
  text: (code: string) => string,
): Response {
  const reader = response.body!.getReader();
  const stream = createSseStream(async (controller) => {
    controller.signal.addEventListener("abort", () => {
      fireAndForget(() => reader.cancel(), { action: "coach.stream.cancel" });
    });
    const decoder = new TextDecoder();
    let rest = "";
    let spoke = false;
    let code = BROKEN_OFF;
    try {
      reading: for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const frames = (rest + decoder.decode(value, { stream: true })).split(
          "\n\n",
        );
        rest = frames.pop() ?? "";
        for (const frame of frames) {
          const event = frame.startsWith("data: ")
            ? JSON.parse(frame.slice("data: ".length))
            : null;
          if (event?.type === "error") {
            code = event.code;
            break reading;
          }
          controller.enqueue(encode(`${frame}\n\n`));
          if (event?.type === "done") return;
          if (event?.type === "token") spoke = true;
        }
      }
    } catch {
      // The stream broke: the same as an end without `done`.
    }
    sendUnsaved(controller, `${spoke ? "\n\n" : ""}${text(code)}`);
  });
  return new Response(stream, {
    status: response.status,
    headers: response.headers,
  });
}

/** Wraps a chat route so that a person in distress is answered in any case. */
export function withCrisisReply<Rest extends unknown[]>(
  route: (request: NextRequest, ...rest: Rest) => Promise<Response>,
): (request: NextRequest, ...rest: Rest) => Promise<Response> {
  return async (request, ...rest) => {
    const body = await distressBody(request);
    if (!body) return route(request, ...rest);
    const plain = mentionsCrisis(body.message);

    // Who is writing, whichever record is open. A signed-out caller is
    // refused here as everywhere.
    const auth = await authenticateCaller();
    const elsewhere = (await readActingCarrier(auth)).kind !== "none";
    const reader: Reader = {
      request,
      locale: await resolveServerLocale({
        request,
        override: typeof body.locale === "string" ? body.locale : null,
        userLocale: auth.user.locale ?? null,
      }),
      userLocale: auth.user.locale,
    };
    const helpNow = () => unsavedReply(crisisReply(reader));
    // The thread of somebody else's record is read by its other guardians
    // and one day by the child: the writer's crisis does not belong there.
    if (plain && elsewhere) return helpNow();

    let response: Response | null = null;
    let code: string | null = null;
    try {
      response = await route(request, ...rest);
      if (answered.has(response)) return response;
      if (!response.ok) code = await refusalCode(response);
      if (!plain && !response.ok && code === null) return response;
    } catch (error) {
      code = thrownCode(error);
      if (!plain && code === null) throw error;
    }
    if (plain) return helpNow();

    const text = (failure: string) =>
      [
        coachErrorSentence(
          getServerTranslator(reader.locale).t,
          failure,
          // The only other record a chat admits is a managed one.
          elsewhere,
        ),
        ...helplines(reader),
      ].join("\n\n");
    return code === null && response?.body
      ? guardStream(response, text)
      : unsavedReply(text(code ?? BROKEN_OFF));
  };
}
