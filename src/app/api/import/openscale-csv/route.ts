/**
 * `POST /api/import/openscale-csv` — an openScale CSV export.
 *
 * Body: the raw export (`text/csv`), streamed. Query:
 * `openscaleCsvQuerySchema`, the zone its wall-clock times are read in.
 * `dryRun=1` checks every row, lists what each value column becomes or why
 * it is not imported, and reports each refused value, writing nothing.
 */
import { NextRequest } from "next/server";

import { apiHandler } from "@/lib/api-handler";
import { importOpenscaleCsv } from "@/lib/import/openscale-csv";
import { handleRecordImport } from "@/lib/import/record-import-route";
import { openscaleCsvQuerySchema } from "@/lib/validations/record-import";

export const dynamic = "force-dynamic";

export const POST = apiHandler(async (request: NextRequest) =>
  handleRecordImport(request, {
    kind: "openscale",
    schema: openscaleCsvQuerySchema,
    run: (args) => importOpenscaleCsv(args),
  }),
);
