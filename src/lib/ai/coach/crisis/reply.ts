/**
 * The fixed answers with the emergency number and the helplines of
 * `crisis-resources.ts`. They ask no model.
 *
 *   - A message that says plainly its writer may hurt themselves
 *     (`mentionsCrisis`) always gets one. The route answers and keeps both
 *     messages in the thread; when it cannot (AI switched off or without
 *     consent, no provider, a spent limit, an unreadable document, a failed
 *     write), or when a guardian writes in a managed profile, the same text
 *     goes out unsaved.
 *   - A message that only sounds near it (`soundsDistressed`) is the model's
 *     to answer. The helplines stand under its answer, once a day in a
 *     thread (`offer.ts`). When no model can answer, not even to the end of
 *     its reply, they stand under the usual sentence for that failure,
 *     unsaved.
 *
 * Every chat route runs inside `withCrisisReply()`. Only a caller the
 * app does not let in is turned away.
 *
 * None of it is logged, audited or passed on: that it was shown says as
 * much about the person as the message does.
 */
import type { NextRequest } from "next/server";

import { coachErrorSentence } from "@/lib/ai/coach/error-sentence";
import { AiUnavailableError } from "@/lib/ai/capabilities/refusal";
import { ConsentRequiredError } from "@/lib/ai/consent-guard";
import { HttpError, requireAuth } from "@/lib/api-handler";
import { readBodyCapped } from "@/lib/http/read-capped";
import type { Locale } from "@/lib/i18n/config";
import { resolveServerLocale } from "@/lib/i18n/server-locale";
import { getServerTranslator } from "@/lib/i18n/server-translator";
import { getEvent } from "@/lib/logging/context";
import { fireAndForget } from "@/lib/logging/fire-and-forget";
import { crisisResourcesForLocale } from "@/lib/mental-health/crisis-resources";
import { createSseStream, type SseController } from "@/lib/sse/create-stream";

import { mentionsCrisis, soundsDistressed } from "./language";
import { takesOffer, underAnswer } from "./offer";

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

/** The emergency line and one entry per helpline, for the reader's country. */
function numbers(reader: Reader): { danger: string; people: string[] } {
  const { t } = getServerTranslator(reader.locale);
  const { emergencyNumber, resources } = crisisResourcesForLocale(
    regionTag(reader.request, reader.locale, reader.userLocale),
  );
  return {
    danger: t("mentalHealth.crisis.ifDanger", { emergency: emergencyNumber }),
    people: resources.map(
      ({ id, contacts }) =>
        `${t(`mentalHealth.crisisResource.${id}.name`)}\n${contacts.join(", ")}`,
    ),
  };
}

/** "Please talk to someone", the emergency number and the helplines. */
function helplines(reader: Reader): string[] {
  const { t } = getServerTranslator(reader.locale);
  const { danger, people } = numbers(reader);
  return [
    t("coach.crisis.talk"),
    danger,
    t("mentalHealth.crisis.resourcesTitle"),
    ...people,
  ];
}

/** The paragraph under a model's answer: an offer that claims nothing. */
export function crisisOffer(reader: Reader): string {
  const { t } = getServerTranslator(reader.locale);
  const { danger, people } = numbers(reader);
  return [t("coach.crisis.offer"), ...people, danger].join("\n\n");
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
const tokenFrame = (token: string) =>
  encode(`data: ${JSON.stringify({ type: "token", token })}\n\n`);

/**
 * Sends `text` as an answer that is kept in no thread. `done` names none: a
 * client would hold on to an empty or foreign id and send it back.
 */
function sendUnsaved(controller: SseController, text: string) {
  controller.enqueue(tokenFrame(text));
  controller.enqueue(encode(`data: ${JSON.stringify({ type: "done" })}\n\n`));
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
 * without `done`, is replaced by the fixed text. A finished answer gets what
 * `offerFor` returns for it: what follows the text (`provenance` and the
 * rest) waits for `done`, which names the message, so that the paragraph
 * reaches the client as the end of the text.
 */
function guardStream(
  response: Response,
  text: (code: string) => string,
  offerFor: (messageId: string) => Promise<string | null>,
): Response {
  const reader = response.body!.getReader();
  const stream = createSseStream(async (controller) => {
    controller.signal.addEventListener("abort", () => {
      fireAndForget(() => reader.cancel(), { action: "coach.stream.cancel" });
    });
    const decoder = new TextDecoder();
    let rest = "";
    let spoke = false;
    let held = false;
    let code = BROKEN_OFF;
    const waiting: Uint8Array[] = [];
    const passOn = () => {
      for (const frame of waiting.splice(0)) controller.enqueue(frame);
    };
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
          const ended = event?.type === "done";
          if (ended && spoke && event.messageId && !controller.signal.aborted) {
            const offer = await offerFor(event.messageId);
            if (offer) controller.enqueue(tokenFrame(underAnswer(offer)));
          }
          waiting.push(encode(`${frame}\n\n`));
          if (event?.type === "provenance") held = true;
          if (ended || !held) passOn();
          if (ended) return;
          if (event?.type === "token") spoke = true;
        }
      }
    } catch {
      // The stream broke: the same as an end without `done`.
    }
    passOn();
    sendUnsaved(controller, `${spoke ? "\n\n" : ""}${text(code)}`);
  });
  return new Response(stream, {
    status: 200,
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

    // A caller the app does not let in is refused here as everywhere. The
    // one who writes is the guardian when a managed profile is open.
    const { user, actor } = await requireAuth(undefined, {
      writeBucket: "own",
    });
    const managed = actor.id !== user.id;
    const reader: Reader = {
      request,
      locale: await resolveServerLocale({
        request,
        override: typeof body.locale === "string" ? body.locale : null,
        userLocale: actor.locale ?? null,
      }),
      userLocale: actor.locale,
    };
    const helpNow = () => unsavedReply(crisisReply(reader));
    // The profile's threads are read by its other guardians and one day by
    // the child: the writer's crisis does not belong there.
    if (plain && managed) return helpNow();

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
          managed,
        ),
        ...helplines(reader),
      ].join("\n\n");
    const offerFor = async (messageId: string) => {
      const offer = crisisOffer(reader);
      // A failed read or write must not cost the person the numbers.
      const takes = await takesOffer({
        userId: user.id,
        messageId,
        offer,
        keep: !managed,
      }).catch(() => true);
      return takes ? offer : null;
    };
    return code === null && response?.body
      ? guardStream(response, text, offerFor)
      : unsavedReply(text(code ?? BROKEN_OFF));
  };
}
