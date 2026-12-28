/** The request header a batch route reads a client's settled reasons from. */
import { z } from "zod/v4";

import { FINAL_REASONS_HEADER } from "@/lib/http/final-reasons";

/**
 * `reasons`: the skip reasons the route tells older iPhone apps as
 * `duplicate`. `only` narrows the entries that applies to.
 */
export function finalReasonsHeader(reasons: readonly string[], only = "") {
  const list = reasons.map((reason) => `\`${reason}\``).join(", ");
  return z.object({
    [FINAL_REASONS_HEADER]: z
      .string()
      .optional()
      .describe(
        `Since v1.51.0. Comma-separated skip reasons the client settles, in any case; names the server does not know are ignored. Released iPhone apps hold a page for a \`skipped\` reason they do not know and send it again, workouts and doses without end, so an iPhone app (\`User-Agent: HealthLog-iOS/…\`) that does not name a reason of ${list} here is answered \`duplicate\` with that \`reason\`${only}: nothing is stored, the entry carries no id, and it counts towards \`duplicates\` instead of \`skipped\`. Named here, and for every other client, the entry is \`skipped\`.`,
      ),
  });
}
