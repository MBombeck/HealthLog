/**
 * OpenAPI route table — medications CRUD, intake, cadence, compliance, AI extraction.
 *
 * Part of the OpenAPI route table; aggregated in `./index.ts`.
 * Schemas come from `src/lib/validations/*` where shared with the
 * runtime request parsing, so the wire contract stays single-source.
 */
import { leafletSearchResource, leafletUrlResourceField } from "./leaflet";
import { relatedList } from "../relation-links";
import { medicationIngredient } from "./ingredients";
import {
  doseHistoryMissedAfter,
  earlierSlotsFields,
} from "./dose-history-slots";
import { nextDoseField, slotDoseField } from "./slot-dose";
import { z } from "zod/v4";
import { MEDICATION_DELIVERY_FORM_VALUES } from "@/lib/medications/delivery-form";
import { baseUpdatedAtField } from "../shared";
import {
  MEDICATION_CATEGORY_VALUES,
  MEDICATION_CONTAINER_TYPE_VALUES,
  MEDICATION_TREATMENT_CLASS_VALUES,
  doseWindowEntrySchema,
  injectionSiteEnum,
  medicationCategoryOrderSchema,
} from "@/lib/validations/medication";
import { medicationExtractionSchema } from "@/lib/ai/coach/medication-extract-prompt";
import {
  MEDICATION_LIST_VIEWS,
  MEDICATION_GROUP_BYS,
  MEDICATION_GROUPS_OPEN,
  MEDICATION_ORDER_ID_MAX_LENGTH,
  MEDICATION_ORDER_MAX_ENTRIES,
} from "@/lib/medication-list-layout";
import { MEDICATION_IMPORT_SKIP_REASONS } from "@/lib/jobs/medication-intake-import";
import { isoDateTime } from "@/lib/validations/datetime";
import { locales } from "@/lib/i18n/config";
import { DOSE_DESCRIPTION } from "@/lib/medications/dose-units";

// ── Medications (v1.5 scheduling) ────────────────────────────────────
//
// The Medication + MedicationSchedule resource shapes documented below
// follow the wire envelope the seven routes registered at the bottom of
// this file emit. `windowStart` / `windowEnd` / `daysOfWeek` /
// `intervalWeeks` are the legacy primitives kept for backwards
// compatibility through the v1.5.x line; `timesOfDay`, `rrule`,
// `rollingIntervalDays`, and `reminderGraceMinutes` are the v1.5
// first-class primitives the wizard + iOS cadence picker write. The
// XOR between `rrule` and `rollingIntervalDays` is documented at the
// schema description AND enforced by the route + a DB CHECK constraint
// so iOS code-gen surfaces the mutual exclusion.

// v1.40 (#1041) — widened from the built-in enum to a string: a category is
// a built-in value or the `custom:<uuid>` key of one of the caller's own
// categories. The component id stays `MedicationCategory` so a generated
// client keeps its type name; a client decodes unknown values tolerantly and
// shows `categoryLabel` when present.
export const medicationCategoryEnum = z.string().meta({
  id: "MedicationCategory",
  description: `Clinical category. One of the built-in values (${MEDICATION_CATEGORY_VALUES.join(", ")}) or, since v1.40, \`custom:<uuid>\`, the key of one of the caller's own categories (see \`GET /api/medications/categories\`), whose label rides beside it as \`categoryLabel\`. A client must decode an unknown value tolerantly and must not write \`category\` back unless the person changed it. Orthogonal to \`MedicationTreatmentClass\`.`,
});

const medicationCategoryLabelField = z
  .string()
  .nullable()
  .describe(
    "v1.40 — the decrypted label of a custom category (`category` = `custom:<uuid>`); null for a built-in category, which a client localises from `category`. Read-only.",
  );

export const medicationCourseResource = z
  .object({
    id: z.string(),
    startsOn: z.iso
      .date()
      .describe("First day of the course, inclusive (`YYYY-MM-DD`)."),
    endsOn: z.iso
      .date()
      .nullable()
      .describe("Last day, inclusive. NULL = open (only the latest course)."),
    endedAt: isoDateTime()
      .nullable()
      .describe(
        "#1280 — the instant `POST /api/medications/{id}/courses/end` ended this course, on its `endsOn` day. No dose slot at or after it is due, reminded or expected, and the course is ENDED from it on. NULL when the whole `endsOn` day counts (an end date set in the editor). Any edit that moves `endsOn` clears it.",
      ),
    status: z
      .enum(["UPCOMING", "CURRENT", "ENDED"])
      .describe(
        "Where today, on the person's clock, sits in this course. A course with `endedAt` is ENDED on its `endsOn` day already.",
      ),
    takenDoses: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Doses logged as taken whose slot falls on a day of this course.",
      ),
    note: z
      .string()
      .nullable()
      .describe("The person's note on this course. Encrypted at rest."),
  })
  .meta({
    id: "MedicationCourse",
    description:
      "v1.40 (#1024) — one course of a medication. Courses never overlap and every course except the latest has ended, so the medication's `startsOn`/`endsOn`/`courseStatus`/`intakeActionable` are always those of the latest course.",
  });

const medicationCourseFields = {
  courses: z
    .array(medicationCourseResource)
    .describe(
      "v1.40 — every course, ascending by start. Empty for a medication taken continuously since creation. Server-resolved; render it, do not recompute it.",
    ),
  courseCount: z.number().int().nonnegative(),
  previousCourseEndedOn: z.iso
    .date()
    .nullable()
    .describe(
      "v1.40 — the last day of the most recent course that has ended (answers 'when did I last take it'); null when none has.",
    ),
  canStartCourse: z
    .boolean()
    .describe(
      "v1.40 — whether `POST /api/medications/{id}/courses` may start a new course now: the medication is active, not one-time, has a course and every course's last day is before today (a course ended today with `POST /api/medications/{id}/courses/end` is over, but a course starting today would share its last day, so the start is offered from the next day), and the caller may start one: the record's owner or the guardian of a managed profile (#1408). Any other delegate always reads false.",
    ),
};

export const medicationCategoryLabelResource = z
  .object({
    key: z
      .string()
      .describe(
        "`custom:<uuid>`, the value a medication's `category` carries when it is filed under this category.",
      ),
    label: z.string().describe("The person's own label, 1 to 40 characters."),
    sortOrder: z
      .number()
      .int()
      .describe("Position in the picker and the filter row, ascending."),
    isActive: z
      .boolean()
      .describe(
        "false = hidden from the picker. Medications filed under a hidden category keep it.",
      ),
    medicationCount: z
      .number()
      .int()
      .nonnegative()
      .describe("How many of the record's medications are filed under it."),
  })
  .meta({
    id: "MedicationCategoryLabel",
    description:
      "v1.40 (#1041) — a medication category the person named themselves, shown next to the built-in ones. At most 20 per account (hidden ones count).",
  });

export const medicationTreatmentClassEnum = z
  .enum(MEDICATION_TREATMENT_CLASS_VALUES)
  .meta({
    id: "MedicationTreatmentClass",
    description:
      "Prisma-level treatment-class discriminator. `GLP1` unlocks the GLP-1 specialist surfaces (injection-site rotation, titration history, pen inventory, GLP-1-aware Coach).",
  });

export const medicationScheduleResource = z
  .object({
    id: z.string(),
    medicationId: z.string(),
    windowStart: z
      .string()
      .describe(
        "Legacy single-time-of-intake (HH:mm, user local). Preserved for backwards compatibility; the new `timesOfDay` array supersedes it.",
      ),
    windowEnd: z
      .string()
      .describe(
        "Legacy reminder-window upper bound (HH:mm). Used to derive the late-classification grace span when `reminderGraceMinutes` is null.",
      ),
    label: z.string().nullable(),
    dose: z
      .string()
      .nullable()
      .describe(
        "Per-schedule dose override. NULL means the schedule inherits `Medication.dose`.",
      ),
    unitsPerDose: z
      .number()
      .nullable()
      .describe(
        "v1.37.10 (#219) — per-slot inventory-units override (may be a split-pill fraction). NULL means the schedule inherits the medication-level `unitsPerDose`. Kept raw so an edit surface can distinguish an explicit value from inheritance; consumers wanting the effective figure read `resolvedUnitsPerDose`.",
      ),
    resolvedUnitsPerDose: z
      .number()
      .describe(
        "v1.37.19 — the EFFECTIVE units one dose of this slot consumes, resolved server-side (`schedule.unitsPerDose ?? medication.unitsPerDose`, matching the intake consumption resolver). Always present; clients never re-derive the inheritance rule.",
      ),
    daysOfWeek: z
      .string()
      .nullable()
      .describe(
        "Legacy persisted recurrence encoding (`null` | `1,3,5` | `i2;1,3,5`). v1.5 readers consult `rrule` first; the field is kept for pre-v1.5 rows. v1.6.0 drops the column.",
      ),
    timesOfDay: z
      .array(z.string())
      .describe(
        "v1.5 first-class points-in-time the dose is taken (HH:mm, user local). Backfilled to `[windowStart]` for every pre-v1.5 row.",
      ),
    reminderGraceMinutes: z
      .number()
      .int()
      .nullable()
      .describe(
        "Reminder grace window in minutes. NULL falls back to the `windowEnd - windowStart` span of a schedule with one time of day; with several times of day, or without a span, it is 60 minutes.",
      ),
    rrule: z
      .string()
      .nullable()
      .describe(
        "RFC 5545 RRULE string (subset). Used for calendar-anchored cadences. **Mutually exclusive with `rollingIntervalDays`** — exactly one of the two is non-null on any v1.5+ schedule (or both are null on legacy rows that haven't been touched since the migration).",
      ),
    rollingIntervalDays: z
      .number()
      .int()
      .nullable()
      .describe(
        "Flexible-rolling interval in days, counted forward from the latest `MedicationIntakeEvent.takenAt`. **Mutually exclusive with `rrule`.**",
      ),
    scheduleType: z
      .enum(["SCHEDULED", "PRN", "CYCLIC"])
      .describe(
        "v1.7.0 schedule-type discriminator. SCHEDULED = rrule / rolling / legacy cadence. PRN = as-needed (never projected, reminded, or counted in compliance expected; still loggable via the intake route). CYCLIC = N weeks on / M weeks off, gating whichever inner cadence the rrule / legacy fields describe.",
      ),
    cyclicOnWeeks: z
      .number()
      .int()
      .nullable()
      .describe(
        'v1.7.0 cyclic "on" weeks. Only meaningful when `scheduleType` is CYCLIC; null otherwise.',
      ),
    cyclicOffWeeks: z
      .number()
      .int()
      .nullable()
      .describe(
        'v1.7.0 cyclic "off" weeks. Only meaningful when `scheduleType` is CYCLIC; null otherwise.',
      ),
    doseWindows: z
      .array(doseWindowEntrySchema)
      .nullable()
      .optional()
      .describe(
        "Per-dose on-time windows as stored. Null when every dose time keeps the default derivation.",
      ),
  })
  .meta({
    id: "MedicationSchedule",
    description:
      "Schedule entry attached to a medication. v1.5 promotes `timesOfDay` to first-class and introduces `rrule` (calendar-anchored cadences) and `rollingIntervalDays` (flexible-rolling cadences). The two recurrence primitives are mutually exclusive — enforced by the Zod refine on writes, the route layer, and a DB CHECK constraint (`medication_schedules_rrule_xor_rolling`). v1.7.0 adds `scheduleType` (SCHEDULED / PRN / CYCLIC) and the cyclic on/off-week fields.",
  });

export const medicationResource = z
  .object({
    id: z.string(),
    userId: z.string().optional().describe("The record the row belongs to."),
    name: z.string(),
    dose: z.string().describe(DOSE_DESCRIPTION),
    treatmentClass: medicationTreatmentClassEnum,
    deliveryForm: z
      .enum(MEDICATION_DELIVERY_FORM_VALUES)
      .optional()
      .describe(
        "How the medication is taken. A one-time injection is `oneShot` with `INJECTION`. `TOPICAL` (since v1.51, feature key `medication.topical`) is on the skin. Over Bearer it comes as `OTHER` unless the request names that key in `X-HealthLog-Hero-Item-Kinds`, and an `OTHER` sent back by such a client keeps `TOPICAL`.",
      ),
    trackInjectionSites: z
      .boolean()
      .optional()
      .describe(
        "Whether intakes record an injection site. Only offered for `INJECTION`.",
      ),
    allowedInjectionSites: z
      .array(injectionSiteEnum)
      .optional()
      .describe("The sites the rotation offers; empty means every site."),
    offeredInjectionSites: z
      .array(injectionSiteEnum)
      .optional()
      .describe(
        "The sites a site picker offers for this medication, resolved by the server: `allowedInjectionSites` (every site when it is empty) minus the account's `globalExcludedInjectionSites`, in canonical order. Empty when the medication is not an `INJECTION` or does not track its sites. Clients render this list and do not re-derive it.",
      ),
    externalSource: z
      .literal("APPLE_HEALTH")
      .nullable()
      .optional()
      .describe(
        "v1.32.25 — provenance of the medication. `APPLE_HEALTH` marks the row a read-only mirror of the iOS 26+ HealthKit Medications sync; NULL is a native HealthLog medication.",
      ),
    externalId: z
      .string()
      .nullable()
      .optional()
      .describe(
        "The source's own identifier for a mirrored medication, paired with `externalSource`; null for a native one.",
      ),
    lowStockNotifiedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "When the low-stock alert last fired for this medication; null when it has not since the stock was last topped up. With a `minimumStockDoses`, every new pack and every count corrected upwards sets it back to null. Server-written.",
      ),
    lowStockNotifiedThresholdDays: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "The runway threshold, in days, that alert fired at; null when it fired for `minimumStockDoses` alone. Server-written.",
      ),
    dosesPerUnit: z
      .number()
      .int()
      .nullable()
      .describe(
        "Doses per pen / vial for inventory tracking. NULL = inventory tracking off.",
      ),
    unitsPerDose: z
      .number()
      .describe(
        "v1.16.10 — inventory units one dose consumes (e.g. 2 tablets of 2 mg for a 4 mg dose). v1.16.12 — may be a split-pill fraction (¼ / ⅓ / ½ / ⅔ / ¾); thirds carry as ≈0.3333 / 0.6667. v1.39.1 (#1034) — any value above 0 and at most 100 with at most 4 decimal places, so also a whole number plus a fraction (1.5, 2.25, 1.3333) or a measured amount (0.8). Default 1. The intake consumption hook decrements this many units per taken dose; dose-derived readouts divide unit counts by it.",
      ),
    reorderLeadDays: z
      .number()
      .int()
      .nullable()
      .describe(
        "v1.17.0 — optional per-medication reorder lead time in days (0–60). The low-stock alert widens its trigger by this lead plus one dose-interval so a refill arrives before the last dose. null = inherit the user-level notificationPrefs.medication.reorderLeadDays default (10).",
      ),
    minimumStockDoses: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "The minimum stock the person wants on hand, in whole doses (1 to 1000); null = none set. Written with POST /api/medications and PUT /api/medications/{id}. Absent on older servers (feature key `medication.minimum-stock`).",
      ),
    active: z
      .boolean()
      .describe(
        "The person's switch: false once the medication is paused or archived. It does not end with the course. #1952 — a medication counts as active when this is true AND `courseStatus` is not ENDED (on the read paths); a course whose end date has passed reads as ended whatever this says. Clients split active from inactive by that rule and keep this switch for the pause control.",
      ),
    notificationsEnabled: z.boolean(),
    liveActivityEnabled: z
      .boolean()
      .describe(
        "v1.7.0 iOS Live Activity opt-in for this medication's reminders. Default false. The iOS client plans its own Activities by it; a server start over the push relay requires it, and a server-started Activity ends once it is off.",
      ),
    criticalAlarmEnabled: z
      .boolean()
      .describe(
        "v1.7.0 iOS 26 AlarmKit critical-reminder opt-in. Default false. Critical alarms bypass the device mute switch / Focus; the server stores the preference only.",
      ),
    atcCode: z
      .string()
      .nullable()
      .describe(
        "v1.9.0 optional WHO ATC classification code (active-substance class, e.g. `A10BX10`). User/clinician-asserted; never machine-guessed. Emitted on the FHIR `medicationCodeableConcept` under `http://www.whocc.no/atc`. NULL = no code captured.",
      ),
    rxNormCode: z
      .string()
      .nullable()
      .describe(
        "v1.9.0 optional RxNorm RxCUI (numeric, US identifier, e.g. `2601723`). Secondary FHIR coding under `http://www.nlm.nih.gov/research/umls/rxnorm`, alongside any ATC code. NULL = no code captured.",
      ),
    note: z
      .string()
      .nullable()
      .describe(
        '#1371 — the person\'s own note on the medication, for directions such as "30 to 60 minutes before food". Free text, at most 500 characters, decrypted on the way out (encrypted at rest). NULL = no note. Show it with the medication and wherever a dose is logged. Set or cleared through `note` on the create and update bodies.',
      ),
    leafletUrl: leafletUrlResourceField,
    pausedAt: isoDateTime().nullable(),
    snoozedUntil: isoDateTime().nullable(),
    remindersActive: z
      .boolean()
      .optional()
      .describe(
        "Present on the READ paths only (list and single GET). v1.42.2 — whether the server sends dose reminders for this medication: true only when `notificationsEnabled` is on, the medication is `active`, its course has not ended (`endsOn` is today or later on the person's clock, or unset), its intake is tracked (`trackIntake`), it is not `asNeeded`, and `autoMarkTaken` is off. The same decision gates every server-side reminder send. A client that arms local reminders arms them from this, not from `notificationsEnabled`. Read-only — computed, not stored.",
      ),
    nextDueAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "Present on the READ paths only — the list and single GET compute it; the create / update responses return the stored row and omit it. v1.7.0 server-computed next due instant across all the medication's schedules (earliest `nextOccurrenceAfter`). Read-only — computed, not stored. NULL when no schedule has an upcoming slot (paused, one-shot in the past, `endsOn` crossed, every schedule PRN). v1.16.4 — when an unresolved slot's anchor has passed but the catch-up band is still open (`anchor < now <= overdueEnd`, current schedule era), this carries THAT slot (a past instant) instead of jumping to the next future slot; `nextDueOverdue` says whether it is still `due` or already `overdue`. The list GET is cached 60 s, so a 60 s staleness is accepted.",
      ),
    nextDose: nextDoseField,
    nextDueOverdue: z
      .boolean()
      .optional()
      .describe(
        "Present on the READ paths only, alongside `nextDueAt`. True when the dose at `nextDueAt` is `overdue` by the dose resolver: past its on-time window (`currentDose.overdueSince`), before its miss cutoff, with no taken / skipped / auto-missed row on it. The same rule as `currentDose.state`, the today rows and the dashboard's `medsToday.nextDueOverdue`. Since v1.50.0 it stays false while the slot is inside its on-time window even after its anchor has passed (that dose reads `due` everywhere); it used to turn true at the anchor. False for a future next-due and when `nextDueAt` is null. Read-only — computed, not stored.",
      ),
    lastTakenAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "Since v1.51.0 on the single GET and the create / update answers too, as on the list: the latest live, non-skipped `takenAt`. A tap within 15 minutes of it on a dose more than 60 minutes ahead asks before it records. Read-only, computed, not stored.",
      ),
    startsOn: isoDateTime()
      .nullable()
      .describe(
        "v1.5 course start (ISO date). Anchors RRULE BYDAY / BYMONTHDAY patterns and the rolling-interval countdown's first window. NULL means active from creation.",
      ),
    endsOn: isoDateTime()
      .nullable()
      .describe(
        "v1.5 course end (ISO date). NULL means chronic. Equals `startsOn` when `oneShot` is true.",
      ),
    endedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "#1280 — the instant the latest course was ended with `POST /api/medications/{id}/courses/end` (the course's own `endedAt`). From it on no dose is due or reminded and `courseStatus` is ENDED; NULL when the course runs to the end of `endsOn`. Read-only — written by the course writer only.",
      ),
    oneShot: z
      .boolean()
      .describe(
        "v1.5 single-administration flag. When true the medication has at most one schedule (no `rrule` / `rollingIntervalDays`), and `active` auto-flips to false once the dose is logged.",
      ),
    asNeeded: z
      .boolean()
      .describe(
        "v1.16.11 as-needed (PRN) flag. When true the medication carries ZERO schedules (the write routes 422 on any schedule entry alongside the flag): it is never due (`nextDueAt` stays null), never reminded, and excluded from every compliance rate/streak — but intakes still log as ad-hoc rows, inventory still consumes per `unitsPerDose`, and the history renders. Stays active indefinitely. Mutually exclusive with `oneShot`.",
      ),
    trackIntake: z
      .boolean()
      .describe(
        "v1.39.1 — intake tracking. True (the default) for every medication that existed before the field. When false the medication is kept as a record: nothing is ever due (`nextDueAt` stays null), nothing reminds on any channel, and it is excluded from every adherence figure. Its stored schedule then travels in `recordedSchedules` while `schedules` is served empty, so a client that arms reminders from `schedules` stays silent without an update.",
      ),
    autoMarkTaken: z
      .boolean()
      .describe(
        "v1.42.2 — doses are recorded automatically. False (the default) for every medication that existed before the field. When true the server records each scheduled dose as taken (an intake with `autoRecorded: true`, `takenAt` = the slot time) shortly after its time passes, from `autoMarkTakenSince` on. A slot the person took, skipped or removed is never touched, and they can still change or skip any dose. No medication reminder is sent for it on any channel while it is on; a client that arms local reminders should not arm them for it either. `notificationsEnabled` keeps the person's own setting and applies again once this is switched off.",
      ),
    autoMarkTakenSince: isoDateTime()
      .nullable()
      .describe(
        "v1.42.2 — when `autoMarkTaken` was last switched on. No slot anchored before it is ever recorded automatically. NULL while the option is off. Read-only — set by the server on the switch.",
      ),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    schedules: z
      .array(medicationScheduleResource)
      .describe(
        "The schedules in force. Empty for an as-needed medication and (v1.39.1) for a medication with `trackIntake: false`, whose stored schedule is in `recordedSchedules`.",
      ),
    recordedSchedules: z
      .array(medicationScheduleResource)
      .optional()
      .describe(
        "v1.39.1 — present only when `trackIntake` is false: the stored schedule, kept as information. Nothing derives a due dose or a reminder from it. Absent on a tracked medication, whose schedule is `schedules`.",
      ),
  })
  .meta({
    id: "Medication",
    description:
      "Server-shaped medication row returned by GET / POST / PUT endpoints. Carries the v1.5 course-window fields (`startsOn`, `endsOn`, `oneShot`) at the medication level and the per-schedule cadence fields on the nested `schedules` array.",
  });

const belowMinimumStockField = z
  .boolean()
  .optional()
  .describe(
    "Whether fewer whole doses are left than `minimumStockDoses` (`stockDosesRemaining` below it; exactly the minimum is enough). Show the notice while it is true; it goes once the stock is refilled. False without a minimum or without a recorded pack, and while the medication is paused, its course has ended or its intake is not tracked. It does not depend on the account's low-stock alert, which decides only about the notification. Absent on older servers (feature key `medication.minimum-stock`). Read-only, computed, not stored.",
  );

export const medicationListEntry = medicationResource
  .extend({
    category: medicationCategoryEnum,
    categoryLabel: medicationCategoryLabelField,
    ...medicationCourseFields,
    // v1.32.25 — mirrored-medication provenance echoed on the list read so
    // the web UI and an operator can tell a mirror row from a native one.
    externalSource: z
      .literal("APPLE_HEALTH")
      .nullable()
      .describe(
        "v1.32.25 — provenance of the medication. `APPLE_HEALTH` marks the row a read-only mirror of the iOS 26+ HealthKit Medications sync; NULL is a native HealthLog medication. Read-only echo of the stored provenance — the create route sets it, the list read surfaces it so mirrored-vs-native is visible without inspecting the iOS client's local registry.",
      ),
    // The list read always computes these two, so they are required here
    // even though the shared base leaves them optional for the write paths.
    nextDueAt: isoDateTime().nullable(),
    nextDueOverdue: z.boolean(),
    nextDose: nextDoseField.unwrap(),
    nextDueScheduleId: z
      .string()
      .nullable()
      .describe(
        "The schedule `nextDueAt` belongs to; null when nothing is due.",
      ),
    remindersActive: z
      .boolean()
      .describe(
        "v1.42.2 — whether the server sends dose reminders for this medication: true only when `notificationsEnabled` is on, the medication is `active`, its course has not ended (`endsOn` is today or later on the person's clock, or unset, and no `endedAt` has passed), its intake is tracked (`trackIntake`), it is not `asNeeded`, and `autoMarkTaken` is off. The same decision gates every server-side reminder send. A client that arms local reminders arms them from this, not from `notificationsEnabled`. Read-only — computed, not stored.",
      ),
    courseStatus: z
      .enum(["UPCOMING", "CURRENT", "ENDED"])
      .describe(
        "v1.39.4 — where today (on the user's clock) sits in the course: UPCOMING before `startsOn`, ENDED after `endsOn`, CURRENT otherwise. Calendar days, both ends inclusive, so a course that ends today is CURRENT all day, unless it was ended with `POST /api/medications/{id}/courses/end`: then it is ENDED from that instant (`endedAt`). Read-only — computed, not stored.",
      ),
    intakeActionable: z
      .boolean()
      .describe(
        "v1.39.4 — whether the medication offers taken / skip today: true only when it is `active`, its intake is tracked (`trackIntake`) and `courseStatus` is CURRENT. Clients render the dose actions from this and do not re-derive it. Logging a past dose from the history is not gated by it. Read-only — computed, not stored.",
      ),
    canEndCourse: z
      .boolean()
      .describe(
        '#1280 — whether `POST /api/medications/{id}/courses/end` may end the course now: true exactly while a course is running (`courseStatus` CURRENT; a medication with no dates is running) and the caller may end it: the owner of the record, or a delegate whose grant manages its medications. False to every other caller. Clients offer "End course" from this and do not re-derive it; the action refuses with 409 `medications.course.notRunning` when it is false. Read-only — computed, not stored.',
      ),
    lastTakenAt: isoDateTime()
      .nullable()
      .describe(
        "Latest non-skipped `MedicationIntakeEvent.takenAt` for the medication. Drives the rolling-cadence countdown surface.",
      ),
    todayEventCount: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Number of ACTIONED intake events for today (user-local day window): rows with a recorded `takenAt` or an explicit skip. Pending projector-minted rows do not count — the card overdue-pill suppression compares this against the passed-dose count, and a pending mint must not read as covered.",
      ),
    stockUnitsRemaining: z
      .number()
      .nullable()
      .describe(
        "v1.16.10 — usable inventory units left across the medication's containers (sum of `unitsRemaining` over ACTIVE / IN_USE items with units left). NULL = inventory tracking off (no items ever registered) or a dose in `applications`, whose amount nobody knows; 0 = tracking on, supply ran out. Read-only — aggregated, not stored.",
      ),
    stockDosesRemaining: z
      .number()
      .int()
      .nullable()
      .describe(
        "v1.16.10 — dose-derived stock as a whole-dose count. v1.37.19 — slot-aware: the divisor is the schedule-weighted average units per dose (each slot's `resolvedUnitsPerDose` weighted by its cadence share), falling back to the medication-level `unitsPerDose` when no schedule derives a consumption rate. `unitsPerDose` may be a fraction (½ tablet ⇒ twice the doses). NULL when `stockUnitsRemaining` is. Drives the table view's Bestand column. Read-only — aggregated, not stored.",
      ),
    runwayDays: z
      .number()
      .int()
      .nullable()
      .describe(
        "v1.37.19 — projected whole days the usable stock covers under the slot-aware burn rate (the same math the low-stock notification engine runs, so the wire and the push can never disagree). NULL = inventory tracking off or no consuming cadence derivable; 0 = tracking on, supply ran out. Read-only — computed, not stored.",
      ),
    lowStockTriggerDays: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "v1.50.0 — the runway in whole days at or below which the medication is low on stock: `max(lowStockRunwayDays, reorderLeadDays + one dose-interval)`, with the medication's own `reorderLeadDays` over the account default, exactly as the low-stock notification decides. A client shows the notice when `runwayDays <= lowStockTriggerDays` and does not re-derive it. NULL when the account switched the low-stock alert off or the schedules consume nothing on a cadence (as needed, intake not tracked). Absent on older servers (feature key `medication.low-stock-trigger`). Read-only — computed, not stored.",
      ),
    belowMinimumStock: belowMinimumStockField,
    hasIngredients: z
      .boolean()
      .optional()
      .describe(
        "v1.43 — whether a composition per unit is stored (`GET /api/medications/{id}` carries it as `ingredients`). Absent on older servers.",
      ),
    leafletSearch: leafletSearchResource,
  })
  .meta({
    id: "MedicationListEntry",
    description:
      "List-row variant of the medication resource enriched with the joined `category`, the v1.32.25 `externalSource` provenance echo, `lastTakenAt`, `todayEventCount`, and the v1.16.10 aggregated stock fields (`stockUnitsRemaining`, `stockDosesRemaining`) the dashboard + iOS client consume. The base medication fields (`id`, `name`, `dose`, `treatmentClass`, `dosesPerUnit`, `active`, `notificationsEnabled`, `pausedAt`, `snoozedUntil`, `startsOn`, `endsOn`, `oneShot`, `createdAt`, `updatedAt`, `schedules`) are inlined; see the `Medication` component for their semantics.",
  });

export const medicationDetailEntry = medicationResource
  .extend({
    // The single GET always computes it; required here like on the list.
    remindersActive: z
      .boolean()
      .describe(
        "v1.42.2 — whether the server sends dose reminders for this medication. See the `Medication` component.",
      ),
    category: medicationCategoryEnum,
    categoryLabel: medicationCategoryLabelField,
    ...medicationCourseFields,
    courseStatus: z
      .enum(["UPCOMING", "CURRENT", "ENDED"])
      .describe(
        "v1.39.4 — where today (on the user's clock) sits in the course: UPCOMING before `startsOn`, ENDED after `endsOn`, CURRENT otherwise. Calendar days, both ends inclusive, so a course that ends today is CURRENT all day, unless it was ended with `POST /api/medications/{id}/courses/end`: then it is ENDED from that instant (`endedAt`). Read-only — computed, not stored.",
      ),
    intakeActionable: z
      .boolean()
      .describe(
        "v1.39.4 — whether the medication offers taken / skip today: true only when it is `active`, its intake is tracked (`trackIntake`) and `courseStatus` is CURRENT. Clients render the dose actions from this and do not re-derive it. Logging a past dose from the history is not gated by it. Read-only — computed, not stored.",
      ),
    canEndCourse: z
      .boolean()
      .describe(
        '#1280 — whether `POST /api/medications/{id}/courses/end` may end the course now: true exactly while a course is running (`courseStatus` CURRENT; a medication with no dates is running) and the caller may end it: the owner of the record, or a delegate whose grant manages its medications. False to every other caller. Clients offer "End course" from this and do not re-derive it; the action refuses with 409 `medications.course.notRunning` when it is false. Read-only — computed, not stored.',
      ),
    stockUnitsRemaining: z
      .number()
      .nullable()
      .describe(
        "v1.37.19 — usable inventory units left (same semantics as the list entry's field): NULL = inventory tracking off; 0 = tracking on, supply ran out.",
      ),
    stockDosesRemaining: z
      .number()
      .int()
      .nullable()
      .describe(
        "v1.37.19 — slot-aware dose-derived stock, mirroring the list entry's field.",
      ),
    runwayDays: z
      .number()
      .int()
      .nullable()
      .describe(
        "v1.37.19 — projected whole days the usable stock covers under the slot-aware burn rate; NULL = tracking off or no consuming cadence.",
      ),
    lowStockTriggerDays: z
      .number()
      .int()
      .nullable()
      .optional()
      .describe(
        "v1.50.0 — the runway in whole days at or below which the medication is low on stock, mirroring the list entry's field. Absent on older servers (feature key `medication.low-stock-trigger`).",
      ),
    belowMinimumStock: belowMinimumStockField,
    hasEffectTarget: z
      .boolean()
      .optional()
      .describe(
        "Whether the effect view has a target: the caller's own pick (`PUT /api/medications/{id}/efficacy/target`) or the one derived from the ATC code or the name. The same answer as `eligible` on `GET /api/medications/{id}/efficacy`, so clients show the effect view from this and do not re-derive it. False for a single dose. Absent on older servers. Read-only, computed, not stored.",
      ),
    ingredients: z
      .array(medicationIngredient)
      .optional()
      .describe(
        "v1.43 — the composition per unit, empty when none is stored. Absent on older servers.",
      ),
    related: relatedList,
    leafletSearch: leafletSearchResource,
  })
  .meta({
    id: "MedicationDetail",
    description:
      "Detail variant of the medication resource enriched with the joined `category`. The base medication fields are inlined; see the `Medication` component for their semantics.",
  });

// v1.16.10 — per-container inventory entity (pen / blister pack /
// bottle). Counts UNITS; the medication's `unitsPerDose` maps units to
// doses. The intake consumption hook decrements `unitsRemaining` per
// taken dose and stamps the intake event with what it consumed.
export const medicationInventoryItemResource = z
  .object({
    id: z.string(),
    userId: z.string(),
    medicationId: z.string(),
    state: z
      .enum(["ACTIVE", "IN_USE", "EXPIRED", "USED_UP"])
      .describe(
        "Container lifecycle state. ACTIVE = unopened; IN_USE = opened (on a PEN / AMPOULE the 30-day in-use clock is running); EXPIRED = printed expiry lapsed, or the in-use window lapsed on a clock-bearing container, with units left; USED_UP = drained (terminal).",
      ),
    containerType: z
      .enum(MEDICATION_CONTAINER_TYPE_VALUES)
      .describe(
        "Kind of physical container (PEN / AMPOULE / BLISTER / INHALER / BOTTLE / OTHER); defaults to OTHER. PEN and AMPOULE are the sealed reservoirs the first dose breaches, so opening one starts a 30-day post-opening window; BLISTER / INHALER / BOTTLE / OTHER hold individually sealed units and expire only on their printed date.",
      ),
    unitsTotal: z
      .number()
      .nullable()
      .describe(
        'Units the container shipped with (tablets / ampoules / puffs; 1–1000). v1.16.12 — fractional, so a split-pill remainder reads cleanly. Dose-derived readouts divide by the medication\'s `unitsPerDose`. v1.18.3 (iOS#31) — NULL when the unit count is unknown (a corrupt or legacy row, or, since v1.51, a pack recorded without it under a dose in `applications`); the client renders "unknown", never a fabricated 0.',
      ),
    unitsRemaining: z
      .number()
      .nullable()
      .describe(
        'Units left in the container. v1.16.12 — fractional (a ½-tablet dose leaves 29.5 of 30). Decremented by the intake consumption hook (FEFO with spillover across containers); refunded when a taken dose is skipped, edited away, or deleted. v1.18.3 (iOS#31) — NULL when the count is unknown (a corrupt or legacy row); v1.51 — also NULL, until the pack is used up (0), while the medication is dosed in `applications` or the `unitsTotal` of the pack is unknown; the client renders "unknown", never a fabricated 0 it could decrement into negatives.',
      ),
    firstUseAt: isoDateTime()
      .nullable()
      .describe(
        "Instant the container was first used. NULL until opened. On a PEN / AMPOULE it starts the 30-day in-use clock; on the other kinds it only records that the pack is open.",
      ),
    expiresAt: isoDateTime()
      .nullable()
      .describe(
        "Persisted MIN(firstUseAt + 30 days, printedExpiry) for a clock-bearing container (PEN / AMPOULE), else printedExpiry alone. NULL when no deadline applies — an opened blister with no printed date has none.",
      ),
    printedExpiry: isoDateTime().nullable(),
    purchasedAt: isoDateTime().nullable(),
    manufacturer: z
      .string()
      .nullable()
      .describe(
        "Marketing-authorisation holder / maker as printed on the carton. NULL for a container registered before the field existed, and for plain supply rows that never carried one.",
      ),
    doseStrength: z
      .string()
      .nullable()
      .describe(
        'Strength as printed on the container, e.g. "5 mg/0.5 ml". Free text, not split into a number + unit — pens state strength per dose, per ml, or per cartridge. NULL when unknown.',
      ),
    notes: z.string().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
  })
  .meta({
    id: "MedicationInventoryItem",
    description:
      "One supply container (pen / blister pack / bottle) of a medication. Counts UNITS — the medication's `unitsPerDose` maps units to doses. The intake write paths consume from the open container first, then first-expiry-first-out over unopened stock.",
  });

// v1.19.0 (iOS#25) — server-computed canonical supply summary returned
// alongside the inventory list. Replaces the former client-side
// derivation so web and iOS render identical Bestand figures from one
// DTO. Pools ACTIVE / IN_USE containers with units left; EXPIRED stock
// is surfaced separately and never counts as available.
export const medicationSupplySummaryResource = z
  .object({
    unitsRemaining: z
      .number()
      .describe(
        "Pooled units across available (ACTIVE / IN_USE, units left) containers. Floored at 0 — a corrupt / legacy negative row can never surface a negative Bestand.",
      ),
    unitsTotal: z
      .number()
      .describe("Pooled capacity across the same available containers."),
    dosesRemaining: z
      .number()
      .describe(
        "Dose-derived headline: `floor(unitsRemaining / unitsPerDose)` (whole doses; a partial dose is not a dose).",
      ),
    dosesTotal: z
      .number()
      .describe("Dose-derived capacity: `floor(unitsTotal / unitsPerDose)`."),
    expiredUnits: z
      .number()
      .describe(
        "Units still sitting in EXPIRED containers — visible to the user as a muted suffix, never folded into the available headline or the runway estimate.",
      ),
  })
  .meta({
    id: "MedicationSupplySummary",
    description:
      "Server-authoritative supply summary for a medication's containers. Computed from the same availability predicate the medications-list payload and the GLP-1 endpoint use, so every surface agrees on what 'remaining' means.",
  });

export const medicationIntakeEventResource = z
  .object({
    id: z.string(),
    userId: z.string(),
    medicationId: z.string(),
    scheduledFor: isoDateTime(),
    takenAt: isoDateTime().nullable(),
    skipped: z.boolean(),
    autoMissed: z
      .boolean()
      .describe(
        "True when the nightly cron closed the slot as missed (no user action). Auto-missed rows count against adherence but never consume inventory.",
      ),
    autoRecorded: z
      .boolean()
      .describe(
        'v1.42.2 — true when the server recorded this dose because the medication has `autoMarkTaken` on, not the person. It counts as taken everywhere (adherence, history, Coach) and consumed inventory like a manual take. Any take or skip the person records on the row clears it. Clients label such a dose "recorded automatically".',
      ),
    attributionSource: z
      .enum(["AUTO", "USER_PIN"])
      .describe(
        "How the row bound to its schedule slot: AUTO = the write path's nearest-slot resolution; USER_PIN = the user explicitly pinned the slot (the dedup converge keeps the pinned row).",
      ),
    source: z.enum(["WEB", "API", "REMINDER", "IMPORT", "APPLE_HEALTH"]),
    takenVia: z
      .enum([
        "WEB",
        "APP",
        "INTEGRATION",
        "TELEGRAM",
        "APPLE_HEALTH",
        "IMPORT",
        "AUTO",
      ])
      .nullable()
      .describe(
        "Where the take on this row came from, whatever wrote the row (`source` keeps the writer that created it, `REMINDER` for a projected slot). Null until a take reaches the row, and on takes recorded before migration 0515.",
      ),
    idempotencyKey: z.string().nullable(),
    createdAt: isoDateTime(),
    updatedAt: isoDateTime(),
    injectionSite: z
      .enum([
        "ABDOMEN_LEFT",
        "ABDOMEN_RIGHT",
        "ABDOMEN_UPPER_LEFT",
        "ABDOMEN_UPPER_RIGHT",
        "THIGH_LEFT",
        "THIGH_RIGHT",
        "UPPER_ARM_LEFT",
        "UPPER_ARM_RIGHT",
      ])
      .nullable()
      .describe(
        "Recorded injection site for a site-tracked medication (GLP-1 rotation surface). NULL when the medication does not track sites or none was recorded.",
      ),
    doseTaken: z
      .string()
      .nullable()
      .describe(
        "Free-text dose actually taken when it differed from the scheduled dose (titration weeks, split doses). NULL = the scheduled dose.",
      ),
    inventoryConsumption: z
      .unknown()
      .nullable()
      .describe(
        "JSON ledger of the container decrements this intake caused (`[{itemId, units}]`), written by the consumption hook. NULL when nothing was consumed (skipped / no tracked inventory).",
      ),
    externalId: z
      .string()
      .nullable()
      .describe(
        "v1.28 — client-supplied stable id for externally-mirrored intakes (Apple Health sync); the dedup key for re-synced rows. NULL for native rows.",
      ),
    syncVersion: z
      .number()
      .int()
      .describe(
        "Monotonic per-row version for incremental sync readers; bumps on every mutation.",
      ),
    deletedAt: isoDateTime()
      .nullable()
      .describe(
        "Soft-delete tombstone. Non-null rows are excluded from every list/aggregate read; sync readers use it to propagate deletions.",
      ),
    appleHealthDeletedAt: isoDateTime()
      .nullable()
      .optional()
      .describe(
        "Since v1.49.0: who deleted a tombstone. Equal to `deletedAt` when the phone reported the dose deleted through `DELETE /api/medications/intake/by-external-ids`; null, or different, when it was deleted in HealthLog. A re-post of a dose deleted in HealthLog is refused (`skipped`, reason `deleted_in_healthlog`), one the phone reported is written again. Null on every live row; do not show it.",
      ),
  })
  .meta({
    id: "MedicationIntakeEvent",
    description:
      "Single dose log row — the FULL row shape both the intake POST (201/200) and the intake list GET return. `takenAt` is non-null for confirmed intakes; `skipped:true` represents a deliberately-missed dose (no inventory consumption).",
  });

export const medicationCadenceTimelinePoint = z
  .object({
    day: isoDateTime(),
    windowStart: isoDateTime(),
    windowEnd: isoDateTime(),
    scheduleIndex: z.number().int().nonnegative(),
    status: z.string(),
  })
  .meta({
    id: "MedicationCadenceTimelinePoint",
    description:
      "One expected-vs-actual dose slot for the cadence timeline chart. `status` is one of `taken | skipped | missed | pending | future` and drives the chip colour.",
  });

export const medicationCadenceChips = z
  .object({
    adherenceRate: z
      .number()
      .nullable()
      .describe(
        "0-100, taken / (taken + missed). Skipped doses are excluded from the denominator — a deliberate decision, not a compliance failure. NULL when no dose was expected in the window (brand-new medication, paused).",
      ),
    currentStreak: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Consecutive days ending at `asOf` where every expected dose was taken or skipped. Days with no expected dose advance the streak; missed days break it. Once the plan holds no dose any more it stops at the last one.",
      ),
    longestStreak: z
      .number()
      .int()
      .nonnegative()
      .describe("Longest all-taken-or-skipped run anywhere in the window."),
    missedLast30: z
      .number()
      .int()
      .nonnegative()
      .describe("Count of missed doses inside the window."),
    windowDays: z
      .number()
      .int()
      .nonnegative()
      .describe("Window size used — mirrors the input for the chart legend."),
  })
  .meta({
    id: "MedicationCadenceChips",
    description:
      "Compliance summary values for the medication detail page chip row.",
  });

export const medicationCadenceResponse = z
  .object({
    windowDays: z.number().int().positive(),
    anchorIso: isoDateTime(),
    next: z
      .object({
        windowStart: isoDateTime(),
        windowEnd: isoDateTime(),
        scheduleIndex: z.number().int().nonnegative(),
      })
      .nullable(),
    chips: medicationCadenceChips,
    timeline: z.array(medicationCadenceTimelinePoint),
  })
  .meta({
    id: "MedicationCadenceResponse",
    description:
      "Cadence + compliance read for a single medication. `next` is the upcoming-dose envelope (null when the course has ended or the rolling clock has no pinning intake yet); `timeline` walks the requested `windowDays` worth of slots in ascending time order.",
  });

export const complianceResult = z
  .object({
    totalExpected: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Full denominator over the window: `taken + skipped + missed`. Cadence-aware. A slot from before the medication's `createdAt` counts only when a recorded row (a take, a skip, or a miss carried in with restored history) claims it, so the days before the medication existed are never missed.",
      ),
    taken: z.number().int().nonnegative(),
    skipped: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Doses the user explicitly skipped — excluded from the `rate` denominator.",
      ),
    missed: z.number().int().nonnegative(),
    rate: z
      .number()
      .int()
      .min(0)
      .max(100)
      .describe(
        "Adherence percentage `round(taken / (taken + missed) * 100)` — `skipped` is excluded from the denominator. Read it only while `scored` is true.",
      ),
    scored: z
      .boolean()
      .describe(
        "Whether a decided dose (taken or missed) stands behind `rate`. False for a new, paused or fully skipped window: `rate` is then arithmetic (100, or 0 on a medication without a plan) and no adherence, so show an empty state.",
      ),
    streak: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Days in a row, up to today, without a missed dose, counted from the first answered dose over the last year. The same number in every window. A day without an expected dose, a paused one included, carries it on. Once the plan holds no dose any more it stops at the last one.",
      ),
  })
  .meta({
    id: "ComplianceResult",
    description:
      "Rolling-window adherence summary. `compliance30` is the authoritative 'last 30 days, taken vs expected' read — clients should display `rate` while `scored` is true rather than re-deriving it from the daily map. Its denominator is `taken + missed`; `totalExpected` also counts the skips and is not the rate's denominator.",
  });

export const dailyComplianceEntry = z
  .object({
    expected: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Engine-computed due-slot count for the day. Equals `expectedCount`; kept for existing consumers.",
      ),
    expectedCount: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "True due-slot count for the day (additive field clients key off so they don't infer due-ness from `expected`).",
      ),
    due: z
      .boolean()
      .describe(
        "`expectedCount > 0`. Paint a per-day glyph as expected/missed ONLY when `due === true`; off-cadence / pre-creation / PRN days are not misses.",
      ),
    taken: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    onTime: z
      .number()
      .int()
      .nonnegative()
      .describe(
        "Doses taken in the on-time band, including the `early` bucket (early counts as compliant).",
      ),
    late: z.number().int().nonnegative(),
    veryLate: z.number().int().nonnegative(),
    early: z
      .number()
      .int()
      .nonnegative()
      .optional()
      .describe(
        "Doses taken before the on-time band's grace start; already folded into `onTime`, surfaced separately for consumers that differentiate.",
      ),
  })
  .meta({
    id: "DailyComplianceEntry",
    description:
      "Per-day compliance cell with the timing breakdown that drives the history glyph track.",
  });

export const complianceDisplay = z
  .object({
    shortDays: z.number().int().positive(),
    longDays: z.number().int().positive(),
    expectedShort: z.number().int().nonnegative(),
    expectedLong: z.number().int().nonnegative(),
    minStableDoses: z.number().int().nonnegative(),
    short: z.object({
      rate: z.number().int().min(0).max(100),
      taken: z.number().int().nonnegative(),
      expected: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "v1.15.9 rate denominator over the short window (`taken + missed`); user skips are excluded. Render `taken / expected · rate%`.",
        ),
      missed: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "v1.15.9 doses counted against the rate over the short window — includes forgotten doses the auto-miss cron flipped.",
        ),
      scored: z
        .boolean()
        .describe("Whether a decided dose stands behind `rate`."),
      streak: z.number().int().nonnegative(),
    }),
    long: z.object({
      rate: z.number().int().min(0).max(100),
      taken: z.number().int().nonnegative(),
      expected: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "v1.15.9 rate denominator over the long window (`taken + missed`).",
        ),
      missed: z
        .number()
        .int()
        .nonnegative()
        .describe(
          "v1.15.9 doses counted against the rate over the long window.",
        ),
      scored: z
        .boolean()
        .describe("Whether a decided dose stands behind `rate`."),
    }),
    currentCycle: z
      .object({
        state: z
          .enum(["on_track", "due", "missed", "none"])
          .describe(
            "Open-cycle state, decoupled from the percentage rows: `on_track` = next dose not yet due; `due` = due now / in grace; `missed` = past grace with no logged intake (the only red state); `none` = no projected next dose (PRN / paused / ended).",
          ),
        nextDueAt: isoDateTime()
          .nullable()
          .describe(
            "The open cycle's due instant. Null when `state` is `none`.",
          ),
        graceUntil: isoDateTime()
          .nullable()
          .describe(
            "End of the due slot's grace window. Null when `state` is `none`.",
          ),
        hasClosedCycles: z
          .boolean()
          .describe(
            "False for a brand-new sparse med with zero closed dose cycles — the percentage rows are vacuous and the card should show a neutral 'not enough data yet' state.",
          ),
      })
      .describe(
        "v1.13.x — the current (open) dose cycle, surfaced so a between-doses sparse med renders a neutral 'next dose in N days' line instead of a scary red 0%. The percentage rows above already exclude the open forward cycle from their denominator.",
      ),
    currentDose: z
      .object({
        status: z
          .enum([
            "upcoming",
            "on_time_window",
            "overdue",
            "missed",
            "taken_on_time",
            "taken_late",
            "skipped",
          ])
          .describe(
            "Per-dose state of the open cycle, server-derived from the window model so the card renders the take-window (green) / overdue / heavily-overdue escalation from one authority. `upcoming` when no dose is open (PRN / paused / ended).",
          ),
        targetAt: isoDateTime()
          .nullable()
          .describe(
            "Target instant of the open dose: the earliest slot still due or overdue, before any upcoming one, so a dose whose clock time has passed stays the current dose until it is recorded or missed. Null when no dose is open.",
          ),
        state: z
          .enum(["upcoming", "due", "overdue", "taken", "skipped", "missed"])
          .nullable()
          .describe(
            "The open dose's resolved state, the same vocabulary as the today list's `state`. Null when no dose is open. `status` above is the same state in the older vocabulary.",
          ),
        takenLate: z
          .boolean()
          .describe("With `state: taken`: taken after the on-time window."),
        slotDose: slotDoseField,
        dueAt: isoDateTime()
          .nullable()
          .describe("When the open dose's window opens."),
        overdueSince: isoDateTime()
          .nullable()
          .describe("End of its on-time window; past it the dose is overdue."),
        missedAfter: isoDateTime()
          .nullable()
          .describe("Its miss cutoff; past it an unanswered dose is missed."),
        lateTakeCounts: z
          .boolean()
          .describe(
            "A take recorded for this dose now still counts for it (late after `overdueSince`).",
          ),
        pastOpenAt: isoDateTime()
          .nullable()
          .describe(
            "The most recent past dose nobody answered, its window closed or not: due or overdue, or missed on today's local day. Can differ from `targetAt`, which names the dose to show. A take or skip control records this one, unless a coming dose is at most 60 minutes ahead and nearer; null when none is open behind now, then the next dose up to six hours ahead. Name it as `scheduledFor`.",
          ),
      })
      .describe(
        "v1.15.9 — the open dose's per-dose status + target, so the card highlights the actionable take-window green and escalates an overdue dose without re-deriving the window math client-side.",
      ),
  })
  .meta({
    id: "ComplianceDisplay",
    description:
      "The two-row card block whose windows scale with dosing cadence (dense meds keep 7 / 30 days, sparse meds step both windows up). NOT the 30-day denominator — that is `compliance30.taken + compliance30.missed`.",
  });

export const medicationComplianceResponse = z
  .object({
    applicable: z
      .boolean()
      .describe(
        "Whether a local adherence percentage applies to this medication.",
      ),
    notApplicableReason: z
      .enum(["NO_LOCAL_SCHEDULE", "INTAKE_NOT_TRACKED"])
      .nullable()
      .describe(
        "Reason adherence is not applicable. NO_LOCAL_SCHEDULE means the medication has no HealthLog-owned expected-dose grid. INTAKE_NOT_TRACKED (v1.39.1) means the medication's intake tracking is switched off (`trackIntake: false`): its schedule is kept as information and nothing is expected from it.",
      ),
    compliance7: complianceResult.describe(
      "Seven-day adherence summary. When applicable is false, this remains a non-null all-zero compatibility placeholder for released clients and must not be rendered as a percentage.",
    ),
    compliance30: complianceResult.describe(
      "Thirty-day adherence summary. When applicable is false, this remains a non-null all-zero compatibility placeholder for released clients and must not be rendered as a percentage.",
    ),
    dailyCompliance: z
      .record(z.string(), dailyComplianceEntry)
      .describe(
        "Flat per-day map keyed YYYY-MM-DD in the user timezone. Empty when adherence is not applicable.",
      ),
    complianceDisplay: complianceDisplay
      .nullable()
      .describe(
        "Cadence-scaled display block, or null when adherence is not applicable.",
      ),
  })
  .meta({
    id: "MedicationComplianceResponse",
    description:
      "Adherence read for a single medication. A scheduled medication with no local schedule returns applicable=false and NO_LOCAL_SCHEDULE rather than a vacuous 100 percent. Scheduled medications that have a local schedule keep the existing cadence-aware arithmetic, including windows with no doses due. PRN behaviour is unchanged.",
  });

export const medicationComplianceSummaryEntry = z
  .object({
    medicationId: z.string(),
    applicable: z
      .boolean()
      .describe(
        "Whether this medication has a local expected-dose grid and therefore a displayable adherence percentage.",
      ),
    notApplicableReason: z
      .enum(["NO_LOCAL_SCHEDULE", "INTAKE_NOT_TRACKED"])
      .nullable(),
    compliance7: complianceResult.describe(
      "Seven-day adherence summary, or an all-zero compatibility placeholder when applicable is false.",
    ),
    compliance30: complianceResult.describe(
      "Thirty-day adherence summary, or an all-zero compatibility placeholder when applicable is false.",
    ),
    compliance60: complianceResult
      .optional()
      .describe("Present only on `?days=60`: the trailing 60 days."),
    compliance90: complianceResult
      .optional()
      .describe("Present only on `?days=90`: the trailing 90 days."),
    compliance180: complianceResult
      .optional()
      .describe("Present only on `?days=180`: the trailing 180 days."),
    compliance365: complianceResult
      .optional()
      .describe("Present only on `?days=365`: the trailing 365 days."),
    complianceDisplay: complianceDisplay.nullable(),
  })
  .meta({
    id: "MedicationComplianceSummaryEntry",
    description:
      "Compact per-medication adherence row for the batched card read. Zero-local-schedule scheduled medications remain present with applicable=false so clients render a settled not-applicable state instead of a loading skeleton.",
  });

// v1.16.5 — schedule-era management (the Zeitplan-tab history timeline).
// Archived eras come from two provenances: the wholesale-replace write
// path (`ARCHIVED`, immutable) and the user-entered pre-tracking flow
// (`MANUAL`, deletable through the `[revisionId]` DELETE).
export const scheduleRevisionEntrySummary = z
  .object({
    timesOfDay: z
      .array(z.string())
      .describe(
        "Dose times (HH:mm, user local) the era ran at. An old row that names none carries its window start, the time its doses were expected at.",
      ),
    label: z.string().nullable(),
    dose: z.string().nullable(),
    scheduleType: z
      .string()
      .describe(
        "Schedule-type discriminator of the archived row (SCHEDULED / PRN / CYCLIC).",
      ),
    rrule: z
      .string()
      .nullable()
      .describe(
        "Calendar rule (RFC 5545) as stored, e.g. `FREQ=WEEKLY;INTERVAL=2;BYDAY=WE`; an old row may carry a part the schedule form does not write (`WKST`, `BYDAY=1MO`). Null when not set.",
      ),
    rollingIntervalDays: z
      .number()
      .int()
      .min(1)
      .nullable()
      .describe("Days after the last intake. Null when not set."),
    daysOfWeek: z
      .string()
      .nullable()
      .describe(
        "Weekdays in the encoding of `MedicationSchedule.daysOfWeek`: `1,3,5`, or `i2;1,3,5` for every second week (0 = Sunday). It may stand beside `rrule`, which wins.",
      ),
    cyclicOnWeeks: z
      .number()
      .int()
      .min(1)
      .nullable()
      .describe("Weeks on; only with `scheduleType` CYCLIC, else null."),
    cyclicOffWeeks: z
      .number()
      .int()
      .min(0)
      .nullable()
      .describe("Weeks off; only with `scheduleType` CYCLIC, else null."),
    rhythmUnreadable: z
      .boolean()
      .describe(
        "True when the archive holds a rhythm that cannot be read. Say so then and show no rhythm; every field null means `every day` only while this is false.",
      ),
  })
  .meta({
    id: "ScheduleRevisionEntry",
    description:
      "Summary of one archived schedule row inside an era: its times and its rhythm, in the names and encoding of the medication's own schedule. Read the rhythm in this order: PRN and a one-shot medication have none; `rollingIntervalDays`; `rrule`; `daysOfWeek`; all null means every day, but only while `rhythmUnreadable` is false. CYCLIC adds the weeks on and off. The rows of one era may differ. Do not derive dose dates from it: the day the count starts from is not part of the answer. The dose windows stay server-side.",
  });

export const scheduleRevisionResource = z
  .object({
    id: z.string(),
    validFrom: isoDateTime({ offset: false }).describe(
      "Inclusive start instant of the era.",
    ),
    validUntil: isoDateTime({ offset: false }).describe(
      "Exclusive end instant of the era — the moment the next plan took over.",
    ),
    source: z
      .enum(["ARCHIVED", "MANUAL"])
      .describe(
        "Provenance. ARCHIVED = minted by the schedule-replace write path (immutable). MANUAL = user-entered pre-tracking era (deletable).",
      ),
    entries: z.array(scheduleRevisionEntrySummary),
  })
  .meta({
    id: "MedicationScheduleRevision",
    description:
      "One archived schedule era covering `[validFrom, validUntil)`. The dose-history ledger, compliance tallies, and cadence chips mint past days against the era that was live then.",
  });

export const scheduleRevisionListResponse = z.object({
  currentSince: isoDateTime({ offset: false }).describe(
    "Instant the LIVE plan took over: the newest revision's `validUntil`, or the medication's `createdAt` when no era has been archived.",
  ),
  revisions: z
    .array(scheduleRevisionResource)
    .describe("Archived eras, newest first."),
});

// v1.5.0 — natural-language medication extraction route. The wizard's
// optional "Beschreiben" overlay POSTs a free-text description and
// receives a partial structured payload the form merges onto whatever
// the user already typed. Citation-guarded (`name` and `dose` are
// dropped when not substring-matched in the original text) and
// closed-enum-validated.
export const medicationExtractRequest = z
  .object({
    text: z
      .string()
      .min(1)
      .max(2000)
      .describe(
        "Free-text medication description (any locale). Up to 2 000 characters. The model never echoes the text back into another tenant — it is only used to produce the structured fields.",
      ),
    locale: z
      .enum(locales)
      .optional()
      .describe("Optional UI locale hint for the model."),
    today: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .optional()
      .describe(
        'Optional override of the reference date used to resolve relative phrases ("tomorrow", "next Monday"). Format: `YYYY-MM-DD`. Defaults to the account\'s own day in its time zone.',
      ),
  })
  .meta({
    id: "MedicationExtractRequest",
    description:
      "Free-text medication description payload. The route runs the text through the Coach provider chain and returns a partial structured payload the wizard merges. Rate-limited 10 requests / 5 minutes / user; budget-gated against the daily Coach token ceiling.",
  });

// v1.15.18 — traceable dose-history read (the "Verlauf" tab ledger). Additive
// GET; iOS-consumed. Transcribed from the handler's `SerializedDoseHistoryRow`
// / response in `src/app/api/medications/[id]/dose-history/route.ts`. v1.32.8
// (iOS #64) adds `intake.source` so a client can label how each dose was
// recorded.
export const doseHistoryQuery = z.object({
  from: isoDateTime()
    .optional()
    .describe(
      "Window start (inclusive). Defaults to 90 days before `to`; clamped to a 366-day span floor. Recorded doses are returned from this instant. A slot from before the medication's `createdAt` appears only when a recorded row (a take, a skip, or a miss carried in with restored history) claims it; the server's own placeholder for such a slot is not returned.",
    ),
  to: isoDateTime()
    .optional()
    .describe(
      "Window end (inclusive). Defaults to now. Must be ≥ `from`. A dose recorded ahead of its slot (the slot's time within a day after `to`) is still returned.",
    ),
  earlierSlots: z
    .enum(["true", "false"])
    .optional()
    .describe(
      "Since v1.51.0. `true` adds `earlierSlots` to the answer and `missedAfter` to every slot, for a form that offers the slots of a day. Announced by the key `medication.dose-history-earlier-slots` in `features` on `GET /api/version`.",
    ),
});

const doseHistoryRow = z
  .object({
    kind: z
      .enum(["slot", "ad_hoc"])
      .describe(
        "`slot` — a scheduled dose window; `ad_hoc` — an entry on no slot: an off-schedule take (`status` `ad_hoc`), or a skipped or missed dose (`status` `skipped` or `missed`).",
      ),
    at: isoDateTime().describe(
      "The slot anchor instant, or the ad-hoc take's own time.",
    ),
    timeOfDay: z
      .string()
      .nullable()
      .describe("The slot's `HH:mm` label, or null for an ad-hoc row."),
    status: z.enum([
      "taken_on_time",
      "taken_late",
      "skipped",
      "missed",
      "upcoming",
      "ad_hoc",
    ]),
    state: z
      .enum(["upcoming", "due", "overdue", "taken", "skipped", "missed"])
      .nullable()
      .describe(
        "The slot's resolved dose state, the same vocabulary as the today rows and `complianceDisplay.currentDose`: an open slot (`status: upcoming`) reads `upcoming`, `due` or `overdue`. Null on an ad-hoc row.",
      ),
    takenLate: z
      .boolean()
      .describe(
        "True when the take came after the on-time window; `state` is then `taken`.",
      ),
    slotDose: slotDoseField,
    missedAfter: doseHistoryMissedAfter,
    pinned: z
      .boolean()
      .optional()
      .describe(
        "Present and true when the row is served by a deliberate user pin ('zugeordnet').",
      ),
    nearestSlot: z
      .object({
        at: isoDateTime(),
        timeOfDay: z.string(),
        filled: z.boolean(),
      })
      .optional()
      .describe(
        "Due-context for an ad-hoc take: the nearest slot it could belong to (preferring an unserved one). `filled` false means the slot can still be offered for pinning.",
      ),
    intake: z
      .object({
        id: z.string().nullable(),
        scheduledFor: isoDateTime(),
        takenAt: isoDateTime().nullable(),
        skipped: z.boolean(),
        autoMissed: z.boolean(),
        autoRecorded: z
          .boolean()
          .describe(
            "v1.42.2 — the dose was recorded automatically (`autoMarkTaken`), not by the person.",
          ),
        doseTaken: z
          .string()
          .nullable()
          .describe("Per-intake dose override; null = configured dose."),
        source: z
          .enum(["WEB", "API", "REMINDER", "IMPORT", "APPLE_HEALTH"])
          .nullable()
          .describe(
            "v1.32.8 (iOS #64) — how the dose was recorded: `WEB` (browser), `API` (Bearer / native app), `REMINDER` (the medication reminder worker), `IMPORT` (CSV importer), `APPLE_HEALTH` (the HealthKit dose-event mirror). Null on legacy rows written before the column carried a value. Derived server-side from the write transport, never client-asserted.",
          ),
      })
      .nullable()
      .describe("The intake attributed to this row, if any."),
  })
  .meta({ id: "DoseHistoryRow" });

export const doseHistoryResponse = z
  .object({
    from: isoDateTime().describe(
      "Start of the window recorded doses were read over: the requested `from` after the span clamp.",
    ),
    to: isoDateTime().describe(
      "End of the window recorded doses were read over: the requested `to`, or the slot time of a dose recorded ahead of its slot when that lies later (at most one day after `to`).",
    ),
    family: z
      .enum(["daily", "weekly", "one_shot", "none"])
      .describe("Cadence family the window's slots were minted under."),
    hasExpectedSlots: z.boolean(),
    rows: z.array(doseHistoryRow),
    ...earlierSlotsFields,
  })
  .meta({
    id: "DoseHistoryResponse",
    description:
      "Per-slot dose ledger over [from, to]: every expected slot with a status plus every off-schedule intake tagged ad-hoc. Built from the same band minter + `reconstructDoseHistory` the compliance % consumes, so the history view and the rate never contradict each other.",
  });

// `GET /api/medications/resolved-slots` (v1.49.0, iOS #191): every scheduled
// dose of the record's active medications over a window of at most 14 days,
// from the same ledger and resolver as the dose history and the today list.
export const resolvedSlotsQuery = z.object({
  from: isoDateTime()
    .optional()
    .describe(
      "Window start (inclusive). Defaults to two days before now, or to ten days before `to` when only `to` is given.",
    ),
  to: isoDateTime()
    .optional()
    .describe(
      "Window end (inclusive). Defaults to eight days after now, or to ten days after `from` when only `from` is given. Must be ≥ `from` and at most 14 days after it, else 422.",
    ),
});

const resolvedSlot = z
  .object({
    slotInstant: isoDateTime().describe(
      "The slot's scheduled time: the same instant as `at` in the dose history and `slotInstant` on the today rows, and what a take of this dose answers as `slotInstant`.",
    ),
    state: z
      .enum(["upcoming", "due", "overdue", "taken", "skipped", "missed"])
      .describe(
        "The resolved dose state, the vocabulary of the today rows and the dose history's `state`: `upcoming` before `dueAt`, `due` from `dueAt`, `overdue` past `overdueSince`, `missed` past `missedAfter` with nothing recorded (or closed by the auto-miss pass), `taken` (see `takenLate`), `skipped`.",
      ),
    takenLate: z
      .boolean()
      .describe("With `state: taken`: taken after the on-time window."),
    dueAt: isoDateTime().describe("When the dose window opens."),
    overdueSince: isoDateTime().describe(
      "The end of the on-time window; past it an open dose is `overdue`. Always present here, unlike the today rows.",
    ),
    missedAfter: isoDateTime().describe(
      "The miss cutoff; past it an unanswered dose is `missed`.",
    ),
    lateTakeCounts: z
      .boolean()
      .describe(
        "A take recorded for this dose now still counts for it: true while `due`, `overdue` and `missed`.",
      ),
    takenAt: isoDateTime()
      .nullable()
      .describe("When the dose was taken; null unless `state` is `taken`."),
    takenVia: z
      .enum([
        "WEB",
        "APP",
        "INTEGRATION",
        "TELEGRAM",
        "APPLE_HEALTH",
        "IMPORT",
        "AUTO",
      ])
      .nullable()
      .describe(
        "How the take was recorded (as on the today rows); null while not taken and for takes recorded before the field existed.",
      ),
    intakeId: z
      .string()
      .nullable()
      .describe(
        "The intake row on the slot, when one exists (a projected pending row included); null for a slot no row holds yet.",
      ),
    pinned: z
      .boolean()
      .describe("True when a deliberate user pin serves the slot."),
  })
  .meta({ id: "ResolvedMedicationSlot" });

export const resolvedSlotsResponse = z
  .object({
    from: isoDateTime().describe("The window start the slots were read over."),
    to: isoDateTime().describe("The window end the slots were read over."),
    medications: z.array(
      z.object({
        medicationId: z.string(),
        family: z
          .enum(["daily", "weekly", "one_shot", "none"])
          .describe("Cadence family the window's slots were minted under."),
        slots: z
          .array(resolvedSlot)
          .describe(
            "Every scheduled dose of the medication with its slot time in the window, oldest first. Off-schedule takes are not slots and are not listed; the dose history has them.",
          ),
      }),
    ),
  })
  .meta({
    id: "ResolvedMedicationSlotsResponse",
    description:
      "Every active medication of the record that can be due (active, not as-needed, intake tracked), each with its resolved slots over the window.",
  });

// `GET` / `POST /api/medications/{id}/intake/backfill` (v1.50.0): the open
// scheduled doses of a range of days, and recording them as taken.
export const medicationBackfillPreviewResponse = z
  .object({
    from: z.string().describe("First local day of the range, as sent."),
    to: z.string().describe("Last local day of the range, as sent."),
    count: z
      .number()
      .int()
      .describe("How many open doses the range holds (the length of `slots`)."),
    stockUnits: z
      .number()
      .nullable()
      .describe(
        "Units recording them would take from stock, capped at the stock on hand; null when there is no stock or nothing open.",
      ),
    slots: z
      .array(
        z.object({
          slotInstant: isoDateTime().describe(
            "The dose's scheduled time, the instant it is recorded at.",
          ),
          dayKey: z
            .string()
            .describe(
              "The local day the dose belongs to in the record owner's zone, `YYYY-MM-DD`, for grouping.",
            ),
        }),
      )
      .describe("The open doses, oldest first."),
  })
  .meta({
    id: "MedicationBackfillPreview",
    description:
      "The scheduled doses of the range that are neither taken nor skipped and whose time has come, from the same dose ledger and resolver as the dose history and the compliance rate: weekdays, interval and cyclic weeks, courses and schedule eras honoured, pause eras left out.",
  });

export const medicationBackfillResult = z
  .object({
    from: z.string(),
    to: z.string(),
    recorded: z
      .number()
      .int()
      .describe(
        "Doses this request recorded as taken at their scheduled time.",
      ),
    alreadyTaken: z
      .number()
      .int()
      .describe(
        "Open doses another write recorded first; nothing was stored for them.",
      ),
    slots: z
      .array(isoDateTime())
      .describe("The scheduled times this request recorded, oldest first."),
  })
  .meta({ id: "MedicationBackfillResult" });

// Zod 4's `.meta()` returns a NEW instance carrying the id rather than
// annotating in place, so the annotated clone is exported and the path table
// references it — a bare call would register nothing.
export const medicationExtractionResult = medicationExtractionSchema.meta({
  id: "MedicationExtractionResult",
  description:
    "Citation-guarded partial extraction of medication scheduling fields. Every field is optional; the wizard merges what is present onto the form state and leaves the rest blank. `name` and `dose` are post-validated against the original free-text and dropped when not substring-matched, so the wizard cannot silently land a hallucinated brand or dose. `cadenceKind` / `doseUnit` / `weekdays` are closed enums; numeric fields are clamped to the wizard's wire bounds.",
});

// v1.16.10 — medications list presentation (cards/table view + manual
// order), persisted per user in its own `User` column following the
// dashboard-widgets / insights-layout per-surface convention.
export const medicationListLayoutSchema = z
  .object({
    version: z.literal(1),
    view: z
      .enum(MEDICATION_LIST_VIEWS)
      .optional()
      .describe(
        'Which presentation /medications renders in. Default "cards". Optional on PUT — when omitted the stored value is preserved (preserve-when-absent, like `chartOverlayPrefs` on the dashboard layout). Always present on responses.',
      ),
    order: z
      .array(z.string().min(1).max(MEDICATION_ORDER_ID_MAX_LENGTH))
      .max(MEDICATION_ORDER_MAX_ENTRIES)
      .optional()
      .describe(
        "User-defined manual medication order (medication ids, first = top), shared by both views. Display-only — unknown / deleted ids are ignored at render time, never 422. Optional on PUT (preserve-when-absent); always present on responses.",
      ),
    groupBy: z
      .enum(MEDICATION_GROUP_BYS)
      .optional()
      .describe('Grouping mode ("none" or "category"). Default "none".'),
    groupsOpen: z
      .enum(MEDICATION_GROUPS_OPEN)
      .optional()
      .describe(
        'Which groups open by default ("expanded", "flagged", "collapsed"). Default "expanded".',
      ),
    categoryOrder: medicationCategoryOrderSchema
      .optional()
      .describe(
        "The category order of the grouped list, first = top: built-in category values and `custom:<uuid>` keys, at most 64. A malformed key is a 422; a well-formed custom key the account does not have is dropped on write. Categories not listed follow in the default order, OTHER last. Optional on PUT (preserve-when-absent); always present on responses.",
      ),
  })
  .meta({
    id: "MedicationListLayout",
    description:
      "Per-user /medications presentation: the card/table view choice plus the manual medication order, category grouping and ordering. Mirrors the dashboard-widgets / insights-layout contract.",
  });

// v1.32.21 — the PUT body additionally carries the optional
// optimistic-concurrency base token (stripped pre-Zod at runtime by
// `takeBaseToken`); GET / PUT responses echo the fresh `updatedAt` token.
export const medicationListLayoutPutBody = medicationListLayoutSchema
  .extend({ baseUpdatedAt: baseUpdatedAtField })
  .meta({
    id: "MedicationListLayoutPutBody",
    description:
      "PUT body for the medications list presentation — the presentation fields plus the optional optimistic-concurrency base token (`baseUpdatedAt`). Omit the token for the legacy unconditional write.",
  });

export const medicationListLayoutResult = medicationListLayoutSchema
  .extend({
    updatedAt: isoDateTime()
      .optional()
      .describe(
        "Optimistic-concurrency token: this resource's own revision at read/write time, which moves only when this resource changes, never on another write to the account. Echo it back as `baseUpdatedAt` on the next write. Opaque.",
      ),
  })
  .meta({
    id: "MedicationListLayoutResult",
    description:
      "Resolved medications list presentation plus the optimistic-concurrency `updatedAt` token.",
  });

// ── Intake-import jobs (v1.33.0) — the per-medication `/api/medications/{id}/
// intake/import` route and the account-wide `/api/medications/intake/
// dose-history-import` route both queue onto `MedicationIntakeImportJob` and
// are polled through the SAME status projection, so the shapes below are
// shared rather than duplicated per route.

// The 16-reason closed set a row can be refused for, exactly as declared in
// `MEDICATION_IMPORT_SKIP_REASONS`. `duplicate_in_file` / `already_recorded`
// are dedup outcomes; `medication_not_found` / `medication_ambiguous` /
// `medication_is_mirrored` / `missing_medication` are medication-matching
// outcomes; `status_*` are source rows whose own status column said the dose
// was never taken (a reminder, an unsent notification, an unrecognised
// status); `missing_timestamp` / `missing_timezone_offset` /
// `unreadable_timestamp` / `implausible_timestamp` are timestamp problems;
// `unreadable_dosage` / `unreadable_row` are malformed cells.
export const medicationImportSkipReasonEnum = z
  .enum(MEDICATION_IMPORT_SKIP_REASONS)
  .meta({
    id: "MedicationImportSkipReason",
    description:
      "Why one source row did not become an intake row. Closed 16-value set: duplicate_in_file, already_recorded, medication_not_found, medication_ambiguous, medication_is_mirrored, status_no_dose_information, status_reminder_event, status_notification_not_sent, status_unknown, missing_timestamp, missing_timezone_offset, unreadable_timestamp, implausible_timestamp, missing_medication, unreadable_dosage, unreadable_row.",
  });

const medicationImportSkipGroup = z
  .object({
    reason: medicationImportSkipReasonEnum,
    count: z.number().int().min(1),
  })
  .meta({ id: "MedicationImportSkipGroup" });

const medicationImportSkipDetail = z
  .object({
    line: z.number().int().describe("1-based source-file row ordinal."),
    reason: medicationImportSkipReasonEnum,
  })
  .meta({
    id: "MedicationImportSkipDetail",
    description:
      "One refused source row, reduced to the ordinal + reason — never the row's own content (no medication name, timestamp, or dosage text).",
  });

// The terminal, persisted result. Reconstructed through a strict allowlist
// (`projectMedicationImportResult`) before it ever reaches a polling
// response, so a compromised or legacy JSON blob cannot smuggle anything
// past this shape.
export const medicationImportResult = z
  .object({
    imported: z.number().int().min(0),
    skipped: z
      .number()
      .int()
      .min(0)
      .describe("Total entries that did not become a row."),
    skipReasons: z
      .array(medicationImportSkipGroup)
      .describe(
        "One entry per reason that actually occurred, count descending then reason — never the same sentence repeated per row. Empty when nothing was skipped.",
      ),
    skipDetails: z
      .array(medicationImportSkipDetail)
      .optional()
      .describe(
        "First bounded source-row details (capped at 200). Absent on a legacy job run before this field existed.",
      ),
    skippedDetailsOmitted: z
      .number()
      .int()
      .min(0)
      .optional()
      .describe(
        "Count of additional skipped rows beyond the `skipDetails` cap, counted without retaining their contents. Absent when nothing was omitted.",
      ),
  })
  .meta({
    id: "MedicationImportResult",
    description:
      "The finished job's outcome. Null while the job is still queued or running — `status` + `progress` are the fields to read meanwhile.",
  });

// The in-flight progress blob a running/queued job carries. Written whole at
// admission time and advanced by the worker in place; unlike `result` it is
// NOT re-validated on read (stored as a bare JSON column), so this documents
// the shape the job worker actually writes rather than a server-enforced
// contract.
export const medicationImportProgress = z
  .object({
    processed: z
      .number()
      .int()
      .min(0)
      .describe("Entries the worker has walked so far, in file order."),
    total: z.number().int().min(0).describe("Entries queued for this job."),
    imported: z
      .number()
      .int()
      .min(0)
      .describe("Entries that have reached the database so far."),
    skippedByReason: z
      .partialRecord(medicationImportSkipReasonEnum, z.number().int().min(1))
      .describe(
        "Running skip tally by reason. A reason with no skips yet is absent from the object, never present as 0.",
      ),
    skipDetails: z
      .array(medicationImportSkipDetail)
      .optional()
      .describe("Same bounded detail list as the finished `result`."),
    skippedDetailsOmitted: z.number().int().min(0).optional(),
    touchedDays: z
      .array(z.string())
      .describe(
        "Deprecated and inert: always `[]` on a job admitted from v1.43.8, when the per-day compliance rollup it drove was removed. A job admitted earlier keeps the days it recorded. Kept for clients that decode it; do not read it.",
      ),
    rollupProcessed: z
      .number()
      .int()
      .min(0)
      .describe(
        "Deprecated and inert: always `0` on a job admitted from v1.43.8. Kept for clients that decode it; do not read it.",
      ),
  })
  .meta({
    id: "MedicationImportProgress",
    description:
      "In-flight job progress, written whole at admission and advanced in place by the worker. Present from the moment the job is created (queued), so `processed: 0, total: N` is the shape a client sees immediately after kickoff, not an empty object.",
  });

export const medicationIntakeImportJobStatusResponse = z
  .object({
    jobId: z.string(),
    status: z
      .enum(["queued", "running", "done", "failed"])
      .describe(
        "queued — admitted, not yet picked up. running — the worker is walking entries. done — finished (see `result` for the outcome, even a fully-refused run). failed — the worker could not complete the run (see `failureReason`).",
      ),
    progress: medicationImportProgress,
    result: medicationImportResult
      .nullable()
      .describe("Set only once `status` is `done`; null before that."),
    failureReason: z
      .string()
      .nullable()
      .describe("Set only when `status` is `failed`; null otherwise."),
    createdAt: isoDateTime(),
    startedAt: isoDateTime()
      .nullable()
      .describe("When the worker picked the job up; null while still queued."),
    completedAt: isoDateTime()
      .nullable()
      .describe("When the job reached `done` or `failed`; null while active."),
  })
  .meta({
    id: "MedicationIntakeImportJobStatusResponse",
    description:
      "Poll target for a queued intake-import job — shared by the per-medication import and the account-wide dose-history import, so a client polls both through one shape.",
  });

// ── Account-wide dose-history import (v1.33.0) ───────────────────────

// The file-level verdict, identical for a dry run and a real submission.
const medicationDoseHistoryImportFile = z
  .object({
    rowsRead: z
      .number()
      .int()
      .min(0)
      .describe("Data rows read from the file, refusals included."),
    queued: z
      .number()
      .int()
      .min(0)
      .describe("Rows that parsed and matched a medication."),
    refused: z
      .number()
      .int()
      .min(0)
      .describe("Total rows that did not queue, across every reason."),
    refusedByReason: z
      .array(medicationImportSkipGroup)
      .describe(
        "One entry per reason that actually occurred, count descending then reason.",
      ),
    unmatchedMedications: z
      .array(z.string())
      .max(50)
      .describe(
        "Medication names the file used that match nothing on the record, deduplicated, first-seen order, capped at 50.",
      ),
    ambiguousMedications: z
      .array(z.string())
      .max(50)
      .describe(
        "Names that match more than one medication, so no single one can be meant. Capped at 50.",
      ),
    mirroredMedications: z
      .array(z.string())
      .max(50)
      .describe(
        "Names that match only a medication mirrored from an external list. Capped at 50.",
      ),
    unknownColumns: z
      .array(z.string())
      .max(50)
      .describe("Header cells the importer has no verdict for. Capped at 50."),
    codingsNotRead: z
      .number()
      .int()
      .min(0)
      .describe("Rows whose `Codings` cell held something left unread."),
    fromArchivedMedications: z
      .number()
      .int()
      .min(0)
      .describe(
        "Rows the file marked as belonging to a medication archived in the source.",
      ),
  })
  .meta({ id: "MedicationDoseHistoryImportFile" });

export const medicationDoseHistoryImportResponse = z
  .object({
    dryRun: z.boolean(),
    jobId: z
      .string()
      .nullable()
      .describe("Null on a dry run (nothing was queued)."),
    status: z
      .literal("queued")
      .optional()
      .describe("Present only on a real (non-dry-run) submission."),
    statusUrl: z
      .string()
      .nullable()
      .describe(
        "Relative poll path (`/api/medications/intake/dose-history-import/{jobId}/status`). Null on a dry run.",
      ),
    file: medicationDoseHistoryImportFile,
  })
  .meta({
    id: "MedicationDoseHistoryImportResponse",
    description:
      "The file-level verdict, plus the queued job pointer on a real submission. A dry run (`?dryRun=1`) returns the same `file` verdict with `jobId`/`statusUrl` null and no `status` field — parses, matches, and reports without writing anything.",
  });

// The 5 file-level (whole-submission) refusal reasons — distinct from the
// 16 per-row `medicationImportSkipReasonEnum` above. `application/json` is
// accepted at the content-type check, but the documented JSON export shape
// always ends in `json_carries_no_intake_time`: it carries `scheduledDate` +
// `status` + `dosage` but no field for when a dose was actually taken, and
// writing the scheduled time as `takenAt` would manufacture an on-time
// history the file never claimed. `text/csv` is the only shape that
// actually imports.
export const medicationDoseHistoryImportFatalReasonEnum = z
  .enum([
    "empty_file",
    "missing_required_columns",
    "unreadable_json",
    "json_not_an_array",
    "json_carries_no_intake_time",
  ])
  .meta({
    id: "MedicationDoseHistoryImportFatalReason",
    description:
      "Whole-file refusal reason on the 422 `errorCode`. empty_file — no data rows. missing_required_columns — the CSV header is missing a column the parser needs. unreadable_json — the body did not parse as JSON. json_not_an_array — parsed JSON is not an array (and no nested array was found under any key). json_carries_no_intake_time — well-formed JSON export input, refused by design (see above).",
  });

// ── The top-level intake aggregator (`/api/medications/intake`) ───────
//
// Two scopes behind one GET plus the status toggle every dose surface posts
// to. Never registered until now: `openapi:check` compares the registry
// against the YAML and never the route tree against the registry.

/**
 * The 200 of a dose POST: a replay, or a take of a slot that already holds a
 * take recorded within two hours of it (`alreadyTaken: true`).
 */
export const repeatedIntakeEventResource = medicationIntakeEventResource
  .extend({
    alreadyTaken: z
      .boolean()
      .describe(
        "True when this POST reported a dose already recorded, or skipped one: the slot it binds to already holds a take. No dose was added and no stock was consumed; the body is the recorded row, so `takenAt` and `takenVia` say when and how. Since v1.51 a take that repeats one only Apple Health had recorded makes the dose HealthLog's own: its time stays, `takenVia` becomes this writer's, and deleting it in Apple Health leaves it. False on a fresh dose (201) and on an idempotency replay (200).",
      ),
  })
  .meta({ id: "RepeatedMedicationIntakeEvent" });

/**
 * The answer of `POST /api/medications/{id}/intake`: the row, and the slot it
 * is on, so the device that recorded the dose lines its own slot up without
 * reading the history again.
 */
export const recordedIntakeEventResource = repeatedIntakeEventResource
  .extend({
    slotInstant: isoDateTime()
      .nullable()
      .describe(
        "Since v1.49.0. The canonical slot the dose is on: the slot the take or skip bound to (by its window, the nearest open slot, a named `scheduledFor` or a `forceSlotInstant` pin), equal to `scheduledFor` then. Null for a dose on no slot (an ad-hoc take or an extra dose, stored on its own instant). On `alreadyTaken` the slot of the recorded take. The device that recorded the dose gets no silent `MEDICATION_INTAKE_SYNC` for it: this field is its answer, and the sync goes to the account's other devices only.",
      ),
  })
  .meta({ id: "RecordedMedicationIntakeEvent" });

export const todayIntakeEntry = z
  .object({
    id: z.string().describe("Intake-event id."),
    medicationId: z.string(),
    scheduledAt: isoDateTime().describe(
      "The slot the dose belongs to — the event's `scheduledFor`, renamed on this wire only.",
    ),
    takenAt: isoDateTime().nullable(),
    syncVersion: z
      .number()
      .int()
      .describe(
        "The row's current version. Send it as `expectedSyncVersion` on `DELETE /api/medications/{id}/intake/{eventId}` to undo this dose only if nothing changed it since; a changed row answers 409 `medications.intake.changedSinceSeen`.",
      ),
    source: z
      .enum(["WEB", "API", "REMINDER", "IMPORT", "APPLE_HEALTH"])
      .describe(
        "Which writer created the row. A take that converges onto a projected or reminder slot keeps `REMINDER` here; read `takenVia` for where the take came from. Values: `WEB` the web app, `API` a Bearer client (the iOS app, the ingest hook a pill box or home automation posts to), `REMINDER` a Telegram reminder button (or the server's own projection while the slot is still open), `IMPORT` a file import, `APPLE_HEALTH` the Apple Health medication sync. Read it with `takenAt` to warn before a second take of the same slot.",
      ),
    takenVia: z
      .enum([
        "WEB",
        "APP",
        "INTEGRATION",
        "TELEGRAM",
        "APPLE_HEALTH",
        "IMPORT",
        "AUTO",
      ])
      .nullable()
      .describe(
        'How the take on this slot was recorded, whatever wrote the row: `WEB` the web app, `APP` a Bearer client such as the iOS app, `INTEGRATION` the ingest hook (a pill box, home automation), `TELEGRAM` a Telegram button, `APPLE_HEALTH` the Apple Health medication sync, `IMPORT` a file import, `AUTO` the server\'s auto-take. Null while the slot is not taken, and on takes recorded before this field existed. Show it with `takenAt` before offering a second take: "already taken at 07:12 via an integration".',
      ),
    status: z
      .enum(["skipped", "taken", "missed", "pending", "snoozed"])
      .describe(
        "Resolved in that precedence order. `missed` is TERMINAL — the nightly cron closed a never-acted slot — and is not a `pending` that can still be answered. `snoozed` means the medication's running deferral holds THIS slot: the slot that was due or overdue when the snooze was set, or, set while none was, the next slot. It is the same rule the reminder worker applies, so another slot of the same medication stays `pending` and is still reminded.",
      ),
    snoozedUntil: isoDateTime()
      .nullable()
      .describe(
        "When the snooze holding this slot ends. Null when no running snooze holds this slot, including other slots of a snoozed medication.",
      ),
    state: z
      .enum(["upcoming", "due", "overdue", "taken", "skipped", "missed"])
      .nullable()
      .describe(
        "The resolved state of this dose, computed once on the server from the same bands the dose history, the adherence rate and the reminders use (the medication's stored dose windows included). `upcoming` before `dueAt`; `due` from `dueAt`; `overdue` past the on-time window (see `overdueSince`) until `missedAfter`; `missed` after that with nothing recorded (or closed by the auto-miss pass); `taken` (see `takenLate`); `skipped`. Render from this instead of fixed thresholds. Null only for a row on no slot that records nothing. Distinct from the older `status` field above.",
      ),
    takenLate: z
      .boolean()
      .describe(
        "With `state: taken`: taken after the on-time window (it still counts, late). False otherwise.",
      ),
    slotInstant: isoDateTime()
      .nullable()
      .describe(
        "The slot's scheduled time. Null for a take on no slot (ad hoc).",
      ),
    dueAt: isoDateTime()
      .nullable()
      .describe("When the dose window opens; the dose is `due` from here."),
    overdueSince: isoDateTime()
      .nullable()
      .describe(
        "Since when the dose is overdue (the end of its on-time window). Null unless `state` is `overdue`.",
      ),
    missedAfter: isoDateTime()
      .nullable()
      .describe(
        "The miss cutoff; past it an unanswered dose is `missed`. Schedule a client-side state change at `dueAt`, `overdueSince` and `missedAfter` instead of polling.",
      ),
    lateTakeCounts: z
      .boolean()
      .describe(
        "A take recorded for this dose now still counts for it (as `taken_late` after the on-time window): true while `due`, `overdue` and `missed`. A client that shows `missed` with a take action says that a late take still counts.",
      ),
    slotDose: slotDoseField,
    doseTaken: z
      .string()
      .nullable()
      .describe(
        "Since v1.51.0. The amount written with this dose, as `intake.doseTaken` of the dose history. Goes before `slotDose`. Null when none was written; then a taken dose has no known amount, and the medication's `dose` is not it.",
      ),
  })
  .meta({
    id: "TodayIntakeEntry",
    description:
      "One of today's dose slots, flattened for the dose sheet and the dashboard tile. A deliberately narrow projection — not the full intake-event row.",
  });

export const complianceDayBucket = z
  .object({
    date: z.string().describe("`YYYY-MM-DD` in the account's timezone."),
    scheduled: z
      .number()
      .int()
      .describe(
        "Doses that were due that day and are decided: taken plus missed, from the dose ledger the medication card reads. A dose still open, one that is not due yet, a deliberate skip and a paused day do not count, and an extra dose does not fill in for a missed one.",
      ),
    taken: z.number().int().describe("Of those, the doses taken."),
  })
  .meta({
    id: "MedicationComplianceDayBucket",
    description:
      "One day of schedule-anchored compliance. Paused days drop out of the denominator, and archived schedule eras are honoured, so `scheduled` reflects what was actually expected at the time.",
  });

// ── GLP-1 detail (`/api/medications/{id}/glp1`) ───────────────────────

export const glp1DoseChange = z
  .object({
    id: z.string(),
    effectiveFrom: isoDateTime(),
    doseValue: z.number(),
    doseUnit: z.string(),
    note: z
      .string()
      .nullable()
      .describe(
        "Titration note, decrypted on read. Null when none was recorded.",
      ),
    clientId: z
      .string()
      .nullable()
      .describe(
        "v1.48.0 — the client's own id for the step, as sent on create; null when none was. Unique per medication.",
      ),
  })
  .meta({
    id: "Glp1DoseChange",
    description:
      "One titration step, oldest first. The note is encrypted at rest and the plaintext column is left null on every write this endpoint makes.",
  });

export const glp1Inventory = z
  .object({
    pensRemaining: z
      .number()
      .int()
      .nullable()
      .describe("Usable containers (ACTIVE or IN_USE with units left)."),
    dosesRemaining: z
      .number()
      .int()
      .nullable()
      .describe(
        "Pooled units divided by the medication's `unitsPerDose`, floored — consumption spills across containers.",
      ),
    weeksOfSupply: z
      .number()
      .int()
      .nullable()
      .describe(
        "Equal to `dosesRemaining`. It is the weekly-cadence approximation the canonical GLP-1 case makes, and it is NOT re-derived for a medication on any other cadence.",
      ),
    lowStock: z
      .boolean()
      .describe(
        "The same reorder-lead-aware runway evaluation the daily low-stock notification runs, so the card and the notification cannot disagree. False whenever the low-stock alert is switched off, and false when no schedule consumes the medication (no consumption means no runway, which is not the same as plenty).",
      ),
  })
  .meta({
    id: "Glp1Inventory",
    description:
      "Running supply math. Computed over the per-container entities when any exist; otherwise, and only then, over the legacy running-sum ledger. Containers always win — the ledger never overrides them.",
  });

export const glp1DetailResponse = z
  .object({
    doseChanges: z
      .array(glp1DoseChange)
      .describe("Full titration history, `effectiveFrom` ascending."),
    recentIntakes: z
      .array(
        z.object({
          takenAt: isoDateTime().nullable(),
          injectionSite: z
            .string()
            .nullable()
            .describe("Recorded site, or null when none was captured."),
        }),
      )
      .describe(
        "The last twelve taken doses, newest first, for the site-rotation view.",
      ),
    inventory: glp1Inventory
      .nullable()
      .describe(
        "Null when the medication has neither containers nor a usable legacy ledger — an unknown supply, which is not zero supply.",
      ),
  })
  .meta({
    id: "Glp1DetailResponse",
    description:
      "The GLP-1 card's extras: titration history, recent injections with their sites, and the running supply math.",
  });

export const glp1InventoryEvent = z
  .object({
    id: z.string(),
    medicationId: z.string(),
    delta: z.number().int().describe("Positive added, negative consumed."),
    reason: z.string(),
    occurredAt: isoDateTime(),
  })
  .meta({
    id: "Glp1InventoryEvent",
    description:
      "A row of the DEPRECATED running-sum inventory ledger. Register containers through the inventory endpoints instead; reads fall back to this ledger only while a medication has no containers at all.",
  });

// ── Per-medication ingest endpoint (`/api/medications/{id}/api-endpoint`) ──
//
// The one place in this module where a raw credential can leave the server,
// and it leaves EXACTLY once: on the PUT that mints it. The GET answers
// presence and a count and nothing else, and a re-enable of an already-enabled
// endpoint answers `token: null` rather than re-issuing — the plaintext is
// hashed at rest and cannot be recovered, so a lost token means minting a new
// one by disabling and enabling again.

export const medicationApiEndpointState = z
  .object({
    enabled: z
      .boolean()
      .describe("True when at least one live token carries this scope."),
    activeTokenCount: z
      .number()
      .int()
      .describe(
        "Live, unrevoked, unexpired tokens scoped to this medication. Normally 0 or 1.",
      ),
  })
  .meta({
    id: "MedicationApiEndpointState",
    description:
      "Presence only. No token, hash or prefix is on this wire — the stored value is an HMAC and there is no path back to the plaintext.",
  });

export const medicationApiEndpointEnabled = z
  .object({
    enabled: z.literal(true),
    activeTokenCount: z.number().int(),
    token: z
      .string()
      .nullable()
      .describe(
        "The raw `hlk_<64 hex>` token, and the ONLY time it is ever returned. Null when the endpoint was already enabled and nothing was minted — check `created` rather than inferring from this. Store it on receipt; it is hashed at rest and cannot be shown again.",
      ),
    created: z
      .boolean()
      .describe("True when this call minted a token, false when one existed."),
  })
  .meta({
    id: "MedicationApiEndpointEnabled",
    description:
      "The answer to enabling the endpoint. A fresh mint is 201 with the token; an already-enabled endpoint is 200 with `token: null` and `created: false`.",
  });

export const medicationApiEndpointDisabled = z
  .object({
    enabled: z.literal(false),
    revokedTokenCount: z
      .number()
      .int()
      .describe("How many live tokens this call revoked."),
  })
  .meta({
    id: "MedicationApiEndpointDisabled",
    description:
      "The answer to disabling. Note the asymmetry: this shape carries `revokedTokenCount` and NOT `activeTokenCount`, so a client decoding one shape for both PUT outcomes will find the key missing.",
  });

// ── Reminder phase config (`/api/medications/{id}/phase-config`) ──────

export const reminderPhaseConfig = z
  .object({
    id: z
      .string()
      .optional()
      .describe(
        "Row id. ABSENT when the read fell through to defaults, because no row exists — which is how a client tells a stored configuration from the fallback.",
      ),
    medicationId: z.string().optional().describe("Absent on the defaults."),
    greenValue: z.number().int(),
    greenMode: z.enum(["MINUTES", "PERCENT"]),
    yellowValue: z.number().int(),
    yellowMode: z.enum(["MINUTES", "PERCENT"]),
    orangeValue: z.number().int(),
    orangeMode: z.enum(["MINUTES", "PERCENT"]),
    redValue: z.number().int(),
    redMode: z.enum(["MINUTES", "PERCENT"]),
  })
  .meta({
    id: "ReminderPhaseConfig",
    description:
      "How long each reminder phase runs for one medication. `MINUTES` is an absolute offset; `PERCENT` is a share of the dose window. Values are 0..1440.",
  });

// ── Side effects (`/api/medications/{id}/side-effects`) ───────────────

export const medicationSideEffect = z
  .object({
    id: z.string(),
    userId: z
      .string()
      .describe(
        "The RECORD owner, which is not the actor on a delegated write.",
      ),
    medicationId: z.string(),
    occurredAt: isoDateTime(),
    category: z
      .string()
      .describe(
        "Where the entry is filed (`GI`, `METABOLIC`, `INJECTION_SITE`, `COGNITIVE`, `GLP1_SPECIFIC`, `GENERAL`); an open string. Derived SERVER-side from `entry` through the authoritative taxonomy. Never accepted from a client — a category sent on the wire is dropped, so a row cannot be stamped with one that contradicts its entry.",
      ),
    entry: z
      .string()
      .describe(
        "The entry's code. Read it as an open string: the server adds codes, and `entryLabel` names one a client does not know yet.",
      ),
    entryLabel: z
      .string()
      .min(1)
      .describe(
        "The entry in words, in the reader's language: an app's `Accept-Language`, else the account's language. Announced by the `medication.side-effect-taxonomy` feature key.",
      ),
    severity: z.number().int().min(1).max(5),
    notes: z
      .string()
      .nullable()
      .describe(
        "The free-text note, decrypted on read. Stored encrypted; the ciphertext column is stripped before the row leaves the server.",
      ),
    notesUnreadable: z
      .boolean()
      .describe(
        "True when a note is stored and could not be decrypted: `notes` is then null, and the row and the rest of the answer stay. False on a row without a note.",
      ),
    createdAt: isoDateTime(),
  })
  .meta({
    id: "MedicationSideEffect",
    description:
      "One logged side effect. Not a clinical record — the account owns it, and it stays deletable at any time rather than locking after a retraction window.",
  });

export const sideEffectTaxonomy = z
  .object({
    set: z
      .enum(["general", "glp1"])
      .describe(
        "`glp1` exactly when the medication's `treatmentClass` is `GLP1`, tablet or injection.",
      ),
    groups: z
      .array(
        z.object({
          key: z
            .string()
            .describe(
              "A stable id for the UI, an open string. NOT the category of its entries: `NAUSEA` sits in `COMMON` and is stored as `GI`.",
            ),
          label: z.string().nullable().describe("Null: draw no group header."),
          entries: z
            .array(
              z.object({
                entry: z
                  .string()
                  .describe(
                    "Send it back as it is, also when the client does not know it.",
                  ),
                label: z.string().min(1),
                noteRequired: z
                  .boolean()
                  .describe(
                    "True: the POST refuses the entry without a note (`medication.sideEffect.noteRequired`).",
                  ),
              }),
            )
            .min(1),
        }),
      )
      .min(1)
      .describe("In display order; no entry appears twice."),
    severity: z
      .array(
        z.object({
          value: z.number().int().min(1).max(5),
          label: z.string().min(1),
        }),
      )
      .length(5)
      .describe("The five steps in ascending order."),
    noteMaxLength: z
      .number()
      .int()
      .describe("The longest note the POST takes, in UTF-16 code units."),
  })
  .meta({
    id: "MedicationSideEffectTaxonomy",
    description:
      "The side effects one medication offers, with their words in the reader's language. The general list has ten entries, plus the injection-site group for an injection; a GLP-1 medication offers its own 22 in five groups, then skin reaction and Other. It names what a picker shows, not what the POST accepts: every entry is taken for every medication.",
  });

/**
 * v1.42.0 — the account-wide adherence figure the batched read carries in
 * `meta.aggregate`, beside the per-medication rows.
 */
export const medicationComplianceAggregate = z
  .object({
    compliance7: complianceResult,
    compliance30: complianceResult,
    compliance60: complianceResult.nullable().optional(),
    compliance90: complianceResult.nullable().optional(),
    compliance180: complianceResult.nullable().optional(),
    compliance365: complianceResult.nullable().optional(),
    medicationCount: z
      .number()
      .int()
      .positive()
      .describe("How many applicable medications the figure is built from."),
  })
  .meta({
    id: "MedicationComplianceAggregate",
    description:
      "One adherence figure for the whole account in the `ComplianceResult` shape, weighted by expected doses: `taken`, `skipped` and `missed` are summed across every medication with `applicable: true`, and `rate` is recomputed from the sums by the per-medication rule (round(100 · taken / (taken + missed)), capped at 100; `scored` is false while nothing was due). Averaging the per-medication rates would let a weekly injection weigh as much as a three-times-daily tablet. `streak` is the shortest per-medication streak. The `complianceN` block for a requested `days` is present when `days` was sent and is not 30.",
  });
