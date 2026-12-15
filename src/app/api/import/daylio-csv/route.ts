/**
 * `POST /api/import/daylio-csv` — a Daylio CSV export (#1694).
 *
 * Body: `multipart/form-data`, the export as `file` and the mood and tag maps
 * beside it (`daylioCsvFormSchema`); they hold the person's own words and
 * stay out of the address. Query: `daylioCsvQuerySchema`, the date order and
 * the zone. `dryRun=1`
 * checks every row and reports every mood name in the file, the tags and
 * metrics the import would create, and each refused row, writing nothing.
 */
import { NextRequest } from "next/server";

import { apiHandler } from "@/lib/api-handler";
import { importDaylioCsv } from "@/lib/import/daylio-csv";
import { handleRecordImport } from "@/lib/import/record-import-route";
import {
  daylioCsvFormSchema,
  daylioCsvQuerySchema,
} from "@/lib/validations/record-import";

export const dynamic = "force-dynamic";

export const POST = apiHandler(async (request: NextRequest) =>
  handleRecordImport(request, {
    kind: "daylio",
    module: "mood",
    schema: daylioCsvQuerySchema,
    form: daylioCsvFormSchema,
    run: (args) => importDaylioCsv(args),
  }),
);
