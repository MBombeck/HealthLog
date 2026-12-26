/**
 * GET /api/mental-health/wording?locale=de
 *
 * The questionnaires' text for a client that does not carry it: what the web
 * check-in shows, out of the same registry (`src/lib/mental-health/wording/`),
 * unchanged. Nothing of the record is in the answer; access is still the
 * screener history's, because the text serves a check-in on that record and
 * the module decides whether there is one.
 */
import { NextRequest } from "next/server";

import { apiHandler, requireRecordAuth } from "@/lib/api-handler";
import { apiSuccess, returnAllZodIssues } from "@/lib/api-response";
import { annotate } from "@/lib/logging/context";
import { wordingFile } from "@/lib/mental-health/wording/resolve";
import { requireModuleEnabled } from "@/lib/modules/gate";
import { questionnaireWordingQuerySchema } from "@/lib/validations/mental-health";

export const GET = apiHandler(async (request: NextRequest) => {
  const { user } = await requireRecordAuth("read", "mind");
  const gate = await requireModuleEnabled(user.id, "mentalHealth");
  if (!gate.enabled) return gate.response;

  const parsed = questionnaireWordingQuerySchema.safeParse(
    Object.fromEntries(request.nextUrl.searchParams),
  );
  if (!parsed.success) {
    annotate({ action: { name: "mental-health.wording.validation-failed" } });
    return returnAllZodIssues(parsed.error, 422);
  }

  const { locale } = parsed.data;
  const file = wordingFile(locale);
  annotate({
    action: { name: "mental-health.wording" },
    meta: { locale, language: file.language },
  });
  return apiSuccess(file);
});
