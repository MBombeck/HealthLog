import { z } from "zod/v4";

import { prisma } from "@/lib/db";
import { annotate } from "@/lib/logging/context";
import { isModuleEnabled } from "@/lib/modules/gate";
import { resolveBaseOrigin } from "@/lib/mcp/oauth/config";
import {
  getMetricBaseline,
  MCP_CLINICAL_SIGNALS,
  MCP_METRIC_STATUS_DISCOVERY,
} from "@/lib/mcp/rich-reads";
import {
  getNutrients,
  resolveNutrientCode,
  NUTRIENT_LABELS,
  type NutrientsDailyResult,
} from "@/lib/mcp/nutrients-read";
import { fenceUserText, scrubFenceMarkers } from "@/lib/ai/coach/data-fence";
import {
  fetchRecord,
  isRecordKind,
  type FetchResult,
} from "@/lib/mcp/record-search";
import { labResultLinks } from "@/lib/mcp/lab-reads";
import { resolveLabReadScope } from "@/lib/labs/lab-read-scope";
import {
  MEDICATION_STATUS_SELECT,
  medicationStatusAt,
  withMedicationStatus,
} from "@/lib/mcp/medication-status";
import { resolveUserTimezone } from "@/lib/tz/resolver";
import {
  readLabReading,
  readLatestLabReading,
} from "@/lib/ai/coach/labs-snapshot";
import {
  boundLinks,
  labResultFetchId,
  linksBySource,
  linksSentence,
  MEDICATION_LINK_TARGETS,
} from "@/lib/mcp/record-links";
import {
  plainClinicalText,
  plainLabText,
  plainNutrientText,
} from "./render/citation-text";
import { fetchDomain, fetchMetricSource } from "./fetch-domain";
import { READ_ONLY_ANNOTATIONS, type McpToolDefinition } from "./types";
import { readMedicationNote } from "@/lib/medications/medication-note";

/**
 * `fetch lab:<analyte>`: the latest reading of the one marker the name means
 * (`lab-read-scope.ts`), with what it is linked to. A name that is part of
 * several markers' names is answered with those names, never with one of their
 * values.
 */
async function fetchLab(
  userId: string,
  id: string,
  rid: string,
  origin: string,
): Promise<FetchResult> {
  const scope = await resolveLabReadScope(userId, rid);
  const latest =
    scope.kind === "one"
      ? await readLatestLabReading(userId, scope.where)
      : null;
  if (!latest) {
    const ambiguous = scope.kind === "ambiguous";
    return {
      id,
      title: ambiguous ? rid : "Not found",
      text: ambiguous
        ? `Several markers carry this in their name: ${fenceUserText(scope.names.join(", "))}. Fetch one of them by its own name.`
        : `No lab result for ${fenceUserText(rid)} is on file.`,
      url: `${origin}/labs`,
      metadata: {
        type: "lab",
        present: false,
        reason: ambiguous ? "ambiguous_analyte" : "analyte_not_found",
      },
    };
  }
  const { links, linksTruncated } = await labResultLinks(userId, latest.id);
  const { reading } = latest;
  // Named after the marker the answer quotes, not after the text asked for.
  const analyte = scrubFenceMarkers(reading.analyte);
  return {
    id,
    title: analyte,
    text: `${plainLabText(
      analyte,
      { present: true, data: { recent: [reading] } },
      await resolveUserTimezone(userId),
    )} ${linksSentence(links)}`,
    // Deep-link to the labs surface filtered to this analyte.
    url: `${origin}/labs?analyte=${encodeURIComponent(reading.analyte)}`,
    metadata: {
      type: "lab",
      analyte,
      readingId: labResultFetchId(latest.id),
      links,
      linksTruncated,
    },
  };
}

/** A reading's own free text, fenced; null stays null. */
function fencedOrNull(value: string | null): string | null {
  return value === null ? null : fenceUserText(value);
}

/**
 * `fetch labresult:<id>`: that one reading, with what it is linked to. The
 * reading is shaped and rendered exactly as `fetch lab:` renders the latest.
 */
async function fetchLabResult(
  userId: string,
  id: string,
  rid: string,
  origin: string,
): Promise<FetchResult> {
  const reading = await readLabReading(userId, rid);
  if (!reading) {
    return {
      id,
      title: "Not found",
      text: "No lab result matches this id.",
      url: `${origin}/labs`,
      metadata: { type: "lab", present: false },
    };
  }
  const { links, linksTruncated } = await labResultLinks(userId, rid);
  const analyte = scrubFenceMarkers(reading.analyte);
  return {
    id,
    title: analyte,
    text: `${plainLabText(
      analyte,
      { present: true, data: { recent: [reading] } },
      await resolveUserTimezone(userId),
    )} ${linksSentence(links)}`,
    url: `${origin}/labs?analyte=${encodeURIComponent(reading.analyte)}`,
    metadata: {
      type: "lab",
      present: true,
      // The analyte view of the same marker: its latest reading and history.
      analyteId: `lab:${analyte}`,
      // A document's words, fenced like every labs answer's free text.
      analyte: fenceUserText(reading.analyte),
      panel: fencedOrNull(reading.panel),
      value: reading.value,
      valueText: fencedOrNull(reading.valueText),
      unit: reading.unit ? fenceUserText(reading.unit) : "",
      referenceLow: reading.referenceLow,
      referenceHigh: reading.referenceHigh,
      rangeStatus: reading.rangeStatus,
      takenAt: reading.takenAt,
      links,
      linksTruncated,
    },
  };
}

/** `fetch med:<id>`: the medication, with what it is linked to. */
async function fetchMedication(
  userId: string,
  id: string,
  rid: string,
  origin: string,
): Promise<FetchResult> {
  const med = await prisma.medication.findFirst({
    where: { id: rid, userId },
    select: {
      name: true,
      dose: true,
      treatmentClass: true,
      asNeeded: true,
      noteEncrypted: true,
      ...MEDICATION_STATUS_SELECT,
    },
  });
  if (!med) {
    return {
      id,
      title: "Not found",
      text: "No medication matches this id.",
      url: `${origin}/medications`,
      metadata: { type: "medication" },
    };
  }
  const note = readMedicationNote(med.noteEncrypted);
  // Plain-text prose, not a JSON blob. `name` / `dose` /
  // `treatmentClass` are user-controlled free text returned as DATA,
  // never interpreted — fenced so that contract is stated on the wire
  // rather than only in the server instructions.
  const text = fenceUserText(
    `${med.name}${med.dose ? ` ${med.dose}` : ""}` +
      `${med.asNeeded ? " (as needed)" : ""}` +
      `${med.treatmentClass ? ` — ${med.treatmentClass}` : ""}.` +
      // #1371 — the person's own note (directions), inside the same fence.
      (note ? ` Note: ${note}` : ""),
  );
  const linked = await linksBySource(
    userId,
    "medication",
    [rid],
    MEDICATION_LINK_TARGETS,
  );
  const { links, linksTruncated } = boundLinks(linked.get(rid) ?? []);
  // The server's own statement, so it stands outside the fence.
  const standing = medicationStatusAt(med, await resolveUserTimezone(userId));
  const status = `Status: ${standing.words ?? standing.status}.`;
  return {
    id,
    title: withMedicationStatus(scrubFenceMarkers(med.name), standing),
    text: `${text} ${status} ${linksSentence(links)}`,
    // Per-item deep-link to the medication detail page.
    url: `${origin}/medications/${encodeURIComponent(rid)}`,
    metadata: {
      type: "medication",
      medicationId: rid,
      status: standing.status,
      links,
      linksTruncated,
    },
  };
}

/**
 * `fetch`, the second half of the `search` + `fetch` pair (see `search.ts`
 * for the wire shapes ChatGPT mandates): hydrates one id into a plain-text
 * citation with a deep link into the HealthLog web app.
 */
export const fetchTool: McpToolDefinition = {
  name: "fetch",
  title: "Fetch one health record",
  description:
    'Hydrate a single record returned by `search`, by its id (e.g. `metric:weight`, `domain:sleep`, `med:<id>`, `lab:LDL`, `labresult:<id>`, `visit:<id>`, `condition:<id>`, `document:<id>`, `vaccination:<id>`). Returns { id, title, text, url, metadata } where `text` is a server-authoritative, plain-text prose summary suitable for citation and `url` deep-links to the specific record in HealthLog. A metric or a domain with measured values answers with its latest day, its mean over the last 30 days and its unit. A visit, condition, document, vaccination, lab or medication carries its key fields and its directly linked records (metadata.links, each with an id `fetch` accepts, a label and a date, at most 25 with metadata.linksTruncated, and \"Linked records: none.\" in the text when there are none); a linked document imported from Paperless-ngx or Papra also names its sourceSystem and sourceId (never an address), and a document is listed only while the Documents module is on. A lab (`lab:<analyte>`) answers with its latest reading (metadata.readingId names it) and lists that reading\'s links (the report it was read from, the visits it is filed against); a name that is part of several markers\' names answers with metadata.reason "ambiguous_analyte" and those names; a lab result (`labresult:<id>`, the id a reading carries in get_labs and the id every link to a lab result uses) answers with that one reading, its value or text result, unit, reference range, in-range/below/above status and date, and that reading\'s own links; a medication says whether it is being taken now (metadata.status: current, planned, paused or ended) and lists its conditions, documents and visits; a document also lists the lab results read from it and the medications filed against it; a document returns its metadata and at most a bounded excerpt of its own indexed text (the words of the stored document), never the file; a document held back from AI reading returns no excerpt and metadata.reason \"ai_read_deferred\". Fields that were never recorded are null. Returns a not-found message when the id does not resolve, and metadata.reason "module_disabled" when the record\'s module is switched off.',
  inputShape: { id: z.string().min(1).max(200) },
  annotations: READ_ONLY_ANNOTATIONS,
  outputShape: {
    id: z.string(),
    title: z.string(),
    text: z.string(),
    url: z.string(),
    metadata: z.record(z.string(), z.unknown()).optional(),
  },
  async run(ctx, args) {
    const id = typeof args.id === "string" ? args.id : "";
    const origin = resolveBaseOrigin();
    const sep = id.indexOf(":");
    const kind = sep > 0 ? id.slice(0, sep) : "";
    const rid = sep > 0 ? id.slice(sep + 1) : "";

    annotate({
      action: { name: "mcp.tool.invoked" },
      meta: { tool: "fetch", kind: kind || "unknown" },
    });

    if (kind === "metric" && rid) {
      // The clinical signals AND the metric-status-only discovery
      // set both sit off the Coach snapshot, so hydrate them through the
      // rollup-backed baseline read rather than the Coach
      // `get_metric_series` path (which would report no data for them).
      const discoverable = [
        ...MCP_CLINICAL_SIGNALS,
        ...MCP_METRIC_STATUS_DISCOVERY,
      ].find((s) => s.key.toLowerCase() === rid.toLowerCase());
      if (discoverable) {
        const baseline = await getMetricBaseline(ctx.userId, {
          metric: discoverable.key,
        });
        return {
          id,
          title: discoverable.label,
          text: plainClinicalText(discoverable.label, baseline),
          url: `${origin}/insights?metric=${encodeURIComponent(discoverable.key)}`,
          metadata: { type: "metric", metric: discoverable.key },
        };
      }
      return fetchMetricSource(ctx.userId, id, rid, origin);
    }

    if (kind === "domain" && rid) {
      const hit = await fetchDomain(ctx.userId, id, rid, origin);
      if (hit) return hit;
    }

    if (kind === "nutrient" && rid) {
      const code = resolveNutrientCode(rid);
      if (!code) {
        return {
          id,
          title: "Not found",
          text: `No nutrient matches "${rid}".`,
          url: `${origin}/insights/nutrients`,
          metadata: { type: "nutrient" },
        };
      }
      const result = (await getNutrients(ctx.userId, {
        nutrient: code,
      })) as NutrientsDailyResult;
      const label = NUTRIENT_LABELS[code];
      return {
        id,
        title: label,
        text: plainNutrientText(label, result),
        url: `${origin}/insights/nutrients`,
        metadata: { type: "nutrient", nutrient: code },
      };
    }

    // A switched-off module answers as switched off, before
    // any row is read, the way the record kinds below do.
    const gatedModule =
      kind === "lab" || kind === "labresult"
        ? "labs"
        : kind === "med"
          ? "medications"
          : null;
    if (
      gatedModule &&
      rid &&
      !(await isModuleEnabled(ctx.userId, gatedModule))
    ) {
      return {
        id,
        title: "Not available",
        text: `This record kind is switched off in HealthLog (module "${gatedModule}"), so nothing of it is shared.`,
        url: `${origin}/insights`,
        metadata: {
          type: gatedModule === "labs" ? "lab" : "medication",
          present: false,
          reason: "module_disabled",
        },
      };
    }

    if (kind === "lab" && rid) return fetchLab(ctx.userId, id, rid, origin);

    if (kind === "labresult" && rid) {
      return fetchLabResult(ctx.userId, id, rid, origin);
    }

    if (kind === "med" && rid) {
      return fetchMedication(ctx.userId, id, rid, origin);
    }

    if (isRecordKind(kind) && rid) {
      return fetchRecord(ctx.userId, kind, rid, origin);
    }

    return {
      id,
      title: "Not found",
      text: `No record matches the id "${id}".`,
      url: `${origin}/insights`,
      metadata: { type: "unknown" },
    };
  },
};
