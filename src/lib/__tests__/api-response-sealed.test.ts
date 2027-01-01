/**
 * A response never carries a sealed column. The rule is a type
 * (`Unsealed` in `@/lib/api-response`), so the type check refuses the payload
 * in every route at once; the `@ts-expect-error` lines below turn red in the
 * same check if the rule stops seeing one of these shapes.
 */
import { describe, expect, it } from "vitest";

import { apiListSuccess } from "@/lib/api/list-cap";
import { apiSuccess, apiSuccessWithMeta } from "@/lib/api-response";
import { outcomeResponse } from "@/lib/documents/ai-runs/http";

const row = {
  id: "a",
  note: null as string | null,
  noteEncrypted: null as Uint8Array | null,
};
const { noteEncrypted: _sealed, ...open } = row;

describe("a success response", () => {
  it("takes a row without its sealed column", async () => {
    const res = apiSuccess({ entries: [open], at: new Date(0), n: 1 });
    expect(Object.keys((await res.json()).data.entries[0])).toEqual([
      "id",
      "note",
    ]);
  });

  it("does not compile with one through the list and run helpers either", () => {
    const cap = { truncated: false, limit: 1 };
    apiListSuccess([open], cap);
    outcomeResponse({ ok: true, data: open });
    // @ts-expect-error a sealed column in a capped list
    apiListSuccess([row], cap);
    // @ts-expect-error a sealed column in the outcome of a run
    outcomeResponse({ ok: true, data: row });
    expect(true).toBe(true);
  });

  it("does not compile with one, at the top, in a list, or in the meta form", () => {
    // @ts-expect-error a sealed column at the top
    apiSuccess(row);
    // @ts-expect-error a sealed column in a list of a nested object
    apiSuccess({ page: { entries: [row] } });
    // @ts-expect-error the same with figures about the payload beside it
    apiSuccessWithMeta({ ...row }, {});
    // @ts-expect-error bytes under any other name
    apiSuccess({ responseBody: new Uint8Array(1) });
    // @ts-expect-error a sealed text column
    apiSuccess({ tokenEncrypted: "x" as string | null });
    expect(true).toBe(true);
  });
});
