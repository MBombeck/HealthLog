/**
 * The server behaviours a client may rely on, by key: the single source of
 * `features` on `GET /api/version`. A client checks for a key instead of
 * comparing version numbers. A key is listed only once its behaviour has
 * fully shipped; each one names the contract it stands for in
 * {@link SERVER_FEATURE_DOCS}. Keys are never renamed or removed while a
 * released client may read them.
 */
export const SERVER_FEATURES = [
  "medication.intake-recorded-push",
  "medication.already-taken",
  "medication.bulk-already-taken",
  "medication.status-already-taken",
  "medication.undo-precondition",
  "medication.edit-precondition",
  "sync.medications-last-updated",
  "medication.live-activity-tokens",
  "push.relay",
  "medication.dose-state",
  "measurement.reading-timezone",
  "apple-health.types-2026-11",
  "medication.snooze-setting",
  "apple-health.effort-scores",
  "medication.intake-sync-version",
  "medication.current-dose-open-slot",
  "cycle.pregnancy-state",
  "profile.emergency-card",
  "push.data-changed",
  "push.healthkit-catch-up",
  "push.security-alert-relay",
  "push.live-activity-relay",
  "push.live-activity-started",
  "day.dose-offset",
  "push.device-diagnostics",
  "medication.resolved-slots",
  "medication.intake-reopened",
  "push.relay-operator-decision",
  "measurement.stats-computed-at",
  "push.live-activity-start-id",
  "documents.lab-values-extract",
  "documents.server-ocr",
  "care.treatment-series",
  "sleep.night-overlays",
  "timeline.compare",
  "timeline.usual-range",
  "profile.emergency-card-apple-wallet",
  "profile.emergency-card-apple-wallet-state",
  "profile.emergency-card-wallet-ready-push",
  "notifications.sync-stalled",
  "insights.same-time-daily-total",
  "push.live-activity-token-state",
  "insights.chart-context",
  "daily.morning",
  "measurements.series-kinds",
  "devices.ignored-fields",
  "insights.briefing-glucose",
  "medication.side-effect-headache",
  "medication.side-effect-taxonomy",
  "medication.low-stock-trigger",
  "medication.minimum-stock",
  "medication.intake-backfill",
  "insights.score-origin",
  "integrations.overview",
  "medication.efficacy-result",
  "account.dismissed-hints",
  "insights.rhythm-events-card",
  "daily.asks",
  "daily.asks-compact",
  "setup.resolved-state",
  "daily.scores-short-labels",
  "daily.asks-source-stalled",
  "insights.scores-short-labels",
  "profile.insurance-number-country",
  "dashboard.tile-comparison-bands",
  "dashboard.default-six-tiles",
  "health-connect.sync",
  "daily.ask-emergency-wallet",
  "records.imaging",
  "nutrition.meals",
  "workouts.list-vocabulary",
  "activity.calendar-change",
  "settings.workouts-summary-layout",
  "records.date-only-input",
  "dashboard.hero-item-kinds-declared",
  "insights.score-detail-v2",
  "seizures.event-read",
  "measurements.delete-matching",
  "integrations.sync-exclusions",
  "health-connect.screen-time",
  "insights.vital-intraday",
  "environment.homes",
  "records.smart-health-card",
  "insights.score-activity-parts",
  "insights.readiness-night-parts",
  "dashboard.hero-rings",
  "dashboard.saved-tile-order",
  "care.treatment-series-conditions",
  "nutrition.meal-source-deletions",
  "nutrition.meal-replaces",
  "measurements.stats-deletion-computed-at",
  "nutrients.computed-at",
  "nutrients.replaces",
  "measurements.stats-replaces",
  "checkups.recommendations",
  "practitioners.suggestions",
  "sleep.night-rating",
  "sleep.pap-nights",
  "encounters.questions",
  "measurements.bp-home-week",
  "labs.ocr-printed-name",
  "insights.glp1-plateau-medication",
  "medication.schedule-revision-rhythm",
  "measurements.series-day-totals",
  "mood.entry-sections",
  "nutrients.meal-codes",
  "measurements.batch-gzip",
  "apple-health.record-origin",
  "apple-health.glucose-meal-time",
  "workout.heart-rate-zones",
  "day.weather",
  "vaccinations.lot-expiry",
  "workouts.delete-any-source",
  "workouts.healthkit-activity-type",
  "apple-health.wheelchair",
  "profile.week-start",
  "settings.vaccinations-group-by",
  "labs.marker-units",
  "labs.marker-unit-change",
  "medication.topical",
  "mental-health.wording",
  "medication.intake-edit-dose",
  "medication.dose-history-earlier-slots",
  "health-connect.pair-link",
  "mutations.create-retry",
  "medication.slot-dose",
  "profile.date-format-slashes",
  "workouts.surfing-climbing",
  "auth.session-ends-at",
  "nutrients.water-set-zero",
  "clinical-records.vital-signs",
] as const;

export type ServerFeature = (typeof SERVER_FEATURES)[number];

/** What each key promises, one line, kept beside the key. */
export const SERVER_FEATURE_DOCS: Record<ServerFeature, string> = {
  "measurements.delete-matching":
    "POST /api/measurements/delete-matching previews and tombstones every reading a list filter matches; a reading the person deleted is never written back by a sync, a provider's re-score included.",
  "integrations.sync-exclusions":
    "GET/POST /api/integrations/sync-exclusions and DELETE /api/integrations/sync-exclusions/{id}: per source, a metric switched off or a date range of it ignored; every sync drops those readings, the batch routes answer them skipped with reason excluded.",
  "medication.intake-recorded-push":
    "A take or skip recorded elsewhere sends MEDICATION_INTAKE_RECORDED to the owner's other iOS devices; since v1.49.0 so does its undo (outcome reopened), and every one carries asOf. Since v1.51.0 slotInstant is the slot the dose answers, never the stored time of the row, and null for an additional take, which answers none.",
  "medication.already-taken":
    "POST /api/medications/{id}/intake and POST /api/ingest/medication carry data.alreadyTaken; a take of a taken slot writes nothing.",
  "medication.bulk-already-taken":
    "POST /api/medications/intake/bulk answers status alreadyTaken per entry with intake, takenAt and takenVia.",
  "medication.status-already-taken":
    "POST /api/medications/intake leaves a recorded take alone and answers it with data.alreadyTaken, and keeps the Idempotency-Key of a take or skip on the row, so expectedIdempotencyKey names it. A dose at a clock time the autumn change repeats is due at the first of its two instants.",
  "medication.undo-precondition":
    "DELETE /api/medications/{id}/intake/{eventId} honours expectedSyncVersion and expectedIdempotencyKey, 409 medications.intake.changedSinceSeen.",
  "medication.edit-precondition":
    "PUT /api/medications/{id}/intake/{eventId} honours expectedSyncVersion in the body, 409 medications.intake.changedSinceSeen.",
  "sync.medications-last-updated":
    "GET /api/sync/state carries medications.lastUpdatedAt.",
  "medication.live-activity-tokens":
    "POST /api/devices takes liveActivityTokens; each Activity is ended by its own push once its dose is answered.",
  "push.relay":
    "The server seals push envelopes and can use the push relay; /api/auth/me push.relay and push.device carry the state, POST /api/devices takes pushKey, relayConsent and relayBinding.",
  "medication.dose-state":
    "Today rows carry the resolved state, takenLate, dueAt, overdueSince and slotInstant; complianceDisplay.currentDose carries the same state, takenLate, dueAt and overdueSince, with its slot as targetAt.",
  "measurement.reading-timezone":
    "POST /api/measurements/batch accepts an optional IANA timeZone per entry; the reading's own zone sets its day for sleep, the day view, list day groups and daily charts.",
  "medication.snooze-setting":
    "GET/PATCH /api/auth/me/notification-prefs carry medication.snoozeMinutes (5–240, default 30); a snooze without snoozedUntil and Telegram's Remind me later button defer by it.",
  "medication.intake-sync-version":
    "Today rows, the single take answers and every landed bulk entry carry the row's syncVersion, the value expectedSyncVersion compares.",
  "medication.current-dose-open-slot":
    "complianceDisplay.currentDose names the earliest slot still due or overdue, so a dose whose time has passed stays current until it is recorded or missed.",
  "apple-health.types-2026-11":
    "The batch ingest accepts the Apple Health cycling distance, rowing distance and speed, and running speed, power, ground contact time, vertical oscillation and stride length types.",
  "apple-health.effort-scores":
    "The batch ingest accepts HealthKit workoutEffortScore, estimatedWorkoutEffortScore and physicalEffort as WORKOUT_EFFORT_SCORE, ESTIMATED_WORKOUT_EFFORT_SCORE and PHYSICAL_EFFORT.",
  "cycle.pregnancy-state":
    "CycleProfileDTO and the cycle calendar carry pregnancy (CyclePregnancyDTO): PREGNANT or POSTPARTUM with its dates, the resolved week and predictionsPaused; PATCH /api/auth/me/cycle-prefs takes pregnancy. While paused the forecast is empty and the verdict is INSUFFICIENT_DATA.",
  "profile.emergency-card":
    "GET /api/emergency-card returns the emergency card; /api/emergency-card/link mints, reads and revokes its read-only hlm_ link, served at /e/{token} with only the fields the owner ticked.",
  "push.data-changed":
    "A device with a push key gets a sealed silent DATA_CHANGED (d.domains, d.changedAt) when a server-side sync stores readings, and since v1.49.0 when doses or schedules change (domains intakes, medications); per device at most once per five minutes and three times an hour, within one silent budget shared with MEDICATION_INTAKE_SYNC, never for a change the device started itself.",
  "push.healthkit-catch-up":
    "A device with a push key whose app registered in the last three days gets a sealed silent HEALTHKIT_CATCH_UP (d.requestedAt) when the account's Apple Health upload is six hours behind; at most three a day, four hours apart.",
  "push.security-alert-relay":
    "SECURITY_ALERT (new sign-in, passkey added or removed, token revoked, refresh-token reuse, a device taken over by another account, a second factor due by a date) reaches sealed and relay-bound devices with ui.level time-sensitive and d.securityKind.",
  "push.live-activity-relay":
    "POST /api/devices takes liveActivityConsent (hl-la-consent-v1), liveActivityWithdraw (hl-la-withdraw-v1), liveActivityStart (push-to-start token with hl-la-start-v1) and liveActivityTokens[].relayStart; the server starts medication Live Activities over the relay and updates only those registered with relayStart, with the closed content state, while push.relay.liveActivity lists start and update (operator switch PUSH_RELAY_LIVE_ACTIVITY, off by default).",
  "push.live-activity-started":
    "push.device.liveActivityStarted on /api/auth/me and in the POST /api/devices answer names the dose ({ medicationId, slotInstant }) of the Live Activity the server started on the calling device; null once that slot is answered, its medication paused or ended, or nothing was started.",
  "day.dose-offset":
    "GET /api/day/{date} symptom events and every GET /api/symptoms/events occurrence carry doseOffset (intakeId, title, minutes) from one rule: the nearest dose taken at or before it on the same local day of the record's zone, else the nearest after it (negative minutes); absent without a timed dose that day or when medications are not readable.",
  "push.device-diagnostics":
    "GET /api/devices/me/push-diagnostics returns the X-Device-Id device's push state: transport, relay and binding state, the silent budget (windowMinutes, limit, wakeLimit, usedInWindow, wakesUsedInWindow, owedSyncs, nextFreeAt), the last delivery per kind, the last receipt and the masked APNs token; 404 for a device that is not the caller's.",
  "medication.resolved-slots":
    "GET /api/medications/resolved-slots?from=&to= returns every medication's resolved slots with their state for a window of at most 14 days (default two days back to eight ahead), from the same resolver as dose-history and the today list.",
  "medication.intake-reopened":
    'MEDICATION_INTAKE_RECORDED carries outcome "reopened" with takenAt and takenVia null when a dose is undone elsewhere, plus asOf (server time) in d and in plaintext; the today list answers with a HealthLog-As-Of header on 200 and 304.',
  "push.relay-operator-decision":
    "/api/auth/me carries push.relay.operatorDecision (undecided | on | off) and push.relay.canDecide; an admin answers the one-time relay question in the web admin (POST /api/admin/push-relay/decision is cookie-only).",
  "measurement.stats-computed-at":
    "POST /api/measurements/batch accepts an optional computedAt (ISO 8601) on stats: rows; a write older than the stored one answers skipped with reason stale, and without computedAt the last write wins.",
  "push.live-activity-start-id":
    "POST /api/devices takes liveActivityTokens[].startId, the s attribute of a relay-started HealthLogDoseAttributes Activity, and names its dose from that start; push.device.liveActivityStarts, always present (empty when none runs), lists every start that may still run by id with startedAt and state (pending from the moment the server records it, accepted once the relay took it; a refused or dropped start leaves it), and liveActivityStarted, when not null, is one of its entries; once a device reports one, it may run one relay-started Activity per dose (at most four Activities in all), and a new start ends no other.",
  "documents.lab-values-extract":
    "POST /api/documents/inbound/{id}/lab-values reads a stored lab report's values by rule, with no model and no AI capability, and stages them as PENDING OBSERVATION facts for the same review the AI extraction fills; a row the reader is unsure about carries needsReview.",
  "documents.server-ocr":
    "The server reads a scanned PDF or a photo by OCR when it indexes the document, in every app language, so its text is searchable and the model-free lab reader can read it; contentIndexSource is local-ocr, and a failed OCR run sets lastIndexOutcome ocr-failed.",
  "care.treatment-series":
    "GET/POST /api/treatment-series, GET/PATCH/DELETE /api/treatment-series/{id} and POST /api/treatment-series/{id}/restore group visits into treatment series (plannedSessions, validUntil, prescriber, performer, episode; a visit joins one through seriesId on POST /api/encounters), and the owner is reminded once before a series with sessions left runs out.",
  "sleep.night-overlays":
    "GET /api/sleep/night carries overlays (SleepNightOverlays: night metrics resolved and bucketed on the server, drawn as given over the main night's timeline; null without a main night or for a reconstructed one), and the sleepNight chart slot of the dashboard preferences stores overlayLines (at most two).",
  "timeline.compare":
    "GET /api/timeline/compare?date=&values= answers each value line's mean over the 28 local days before date and the 28 from it on, with the measured days of each side, change (up, down, same; null with fewer than 14 measured days on a side) and lanes, the entries that began or ended in those weeks, shaped as on GET /api/timeline. after.complete is false while the 28 days still run, and after.to is then today. Show change as given; it states a direction, never a cause.",
  "timeline.usual-range":
    "GET /api/timeline/usual-range?value=&date= answers band (lo, hi, n) or null: the person's own usual range for one value line, the same range GET /api/day/{date} gives that value. Read it when a line is tapped, draw it as a pale band behind the line, and call it the person's usual range, never normal or healthy.",
  "profile.emergency-card-apple-wallet":
    "GET /api/emergency-card/wallet/apple (also emergencyCard.wallet.apple on /api/auth/me) says whether an Apple Wallet pass of the emergency card can be made, who signs it and the pass it has; GET /api/emergency-card/wallet/apple/pass serves the signed .pkpass to a cookie or a full-access token, and an installed pass is kept current. Making and withdrawing the pass are cookie-only.",
  "profile.emergency-card-apple-wallet-state":
    "emergencyCard.wallet.apple carries state (available | relay_off | relay_not_ready | not_configured | no_https_origin | api_disabled | not_allowed), relayAction (enable | ask_admin, only with relay_off, by the caller's own role) and relayHintDismissed; POST /api/emergency-card/wallet/apple/relay-hint records the caller's no. A server that signs with its own WALLET_APPLE_* never reads relay_off.",
  "profile.emergency-card-wallet-ready-push":
    "EMERGENCY_CARD_WALLET_READY is a notification event (default on): once per Wallet pass, at most twice per person, while the pass is live, emergencyCard.wallet.apple.state is available, no device registered the pass and the card shows something; never for a managed profile. Its category is the event name and its tap opens the add-pass sheet (web: /emergency-card#wallet). POST /api/emergency-card/wallet/apple/ready-push/dismiss records the person's no, per person, and it is never sent again; a tap that finds the pass no longer available is not a no.",
  "notifications.sync-stalled":
    "SYNC_STALLED is a notification category (default on, toggled per channel in the notification preferences): once per stall and in daytime, the owner is told that a daily source went quiet, among them an iPhone whose Apple Health upload stopped and, since v1.50.0, an Android device whose HealthLog Sync upload stopped; GET /api/integrations/healthkit carries quietDevices (model, quietSince). The push names the source as a connection key (apple-health, garmin, google-health, health-connect-app, nightscout, oura, polar, whoop, withings), and its deep link is always /settings/integrations#<source>, the source's card on the integrations page: a direct push carries it as url, a relay push carries only d.source and the client builds the same path.",
  "insights.same-time-daily-total":
    "SAME_TIME_BASELINE on GET /api/insights/derived carries mode: hourly is the hour-by-hour comparison, daily_total compares today's running total from a once-a-day source with the usual full day (dayRangeReached not_yet, within or above; gated reasons learning_usual_total and no_total_today).",
  "push.live-activity-token-state":
    "push.device on /api/auth/me and in the POST /api/devices answer carries liveActivityStartToken (the server holds a push-to-start token the relay still takes) and liveActivityPushToken (it holds the legacy Live Activity push token of the direct path), booleans only, so the app re-sends a token only when the server lacks it.",
  "insights.chart-context":
    "GET /api/insights/context returns the marks a metric chart draws: medications[] (start, stop, doseChange, pause, resume with date, name, dose, estimated, href), illnesses[] (acute episodes, start, end, label, href) and cyclePhases[] (phase, start, end inclusive), read from the timeline lanes, each empty when its module is off or its section not shared; optional from/to cut the window.",
  "insights.rhythm-events-card":
    "GET /api/insights/rhythm-events carries card: eventIds, the notices of the last days (30) the caller has not put away, and putAwayId, the id to send as dismiss to PATCH /api/auth/me/dismissed-hints. Show a notice card for eventIds only; a notice that reaches the server later brings it back. events stays the whole history.",
  "account.dismissed-hints":
    "GET /api/auth/me carries dismissedHints, the ids of the one-time hints the account has closed (a family such as timeline-readiness, or family.member such as i18n-banner.fr); PATCH /api/auth/me/dismissed-hints with dismiss and/or restore changes it and answers the stored list. Restoring a family restores its members. Show a hint only while neither its id nor its family is listed.",
  "environment.homes":
    "Several saved homes, one active: GET /api/environment carries homes, activeHomeId and firstHomeDay; POST /api/environment/homes saves one, DELETE /api/environment/homes/{id} removes an inactive one, PUT /api/environment/homes/active switches (for the whole UTC day; earlier days keep theirs); POST /api/tokens/environment-home mints a token that can only switch.",
  "insights.score-activity-parts":
    "The health score's ACTIVITY pillar value (GET /api/analytics healthScore.pillars, GET /api/insights/derived HEALTH_SCORE pillars) carries activityParts: decidedBy (steps | exercise), capped, steps { score, stepsPerDay, plateau } or null, exercise { score, aerobicScore, strengthScore, moderateMinPerWeek, vigorousMinPerWeek, strengthDaysPerWeek } or null. The pillar score is the higher part, exercise held to 50 points above steps; observed and reference are the deciding part's. Show the parts as given, never recompute them.",
  "insights.readiness-night-parts":
    "READINESS reads resting pulse and HRV from the night (the main sleep session) against the device's own last 60 nights when it has seven, HRV the account's one measure (hrvMeasure: RMSSD whenever it has any, SDNN only without), else the day's value as before. components adds load (7-day against 42-day training load), sleepDebt (five-night balance) and the dampers temperature and spo2 (weight 0, they only take points off). ScoreDetail.method carries references (one row per input with its own study). STRAIN_SCORE counts a workout without a heart-rate series by its rated effort. Over Bearer the rows of the new parts (load, sleepDebt, temperature, spo2, and effort in the strain method), in GET /api/insights/derived and /derived/batch for READINESS, STRAIN_SCORE and the components of RECOVERY_SCORE, come only when the request names this key in the X-HealthLog-Hero-Item-Kinds header; without it score, coverage counts, minimum and weights stay the true ones, so the weights listed add up to less than 1. Every part and method input carries label, its name in the response language: show it as given, never the key.",
  "dashboard.hero-rings":
    "The start page's score row holds the rings the person chose, in their order: three by default (HEALTH_SCORE, SLEEP_SCORE, READINESS), any number of rings may be chosen, from one up to every ring (no cap on selectedScoreRings or heroRingOrder, each id once; HEALTH_SCORE is in heroRingOrder only when chosen). A layout last saved with heroRingOrder before 1.51 (no heroRingsVersion) that holds HEALTH_SCORE and three rings more shows its first three; a PUT carrying heroRingOrder marks the choice as made under these rules. GET /api/daily/morning heroRings carries chosen (the full choice in order), shown (the chosen rings with a value today, in order, filled to three with the next rings that have one: HEALTH_SCORE, SLEEP_SCORE, READINESS, RECOVERY_SCORE, MED_COMPLIANCE, never CYCLE, which shows only when chosen; so a choice of one or two still shows three; more than three only when chosen) and choices (the rings a picker offers: those with a value, the chosen ones, and CYCLE while the cycle module is on and a cycle profile exists; never CYCLE under the cycle's discreet mode); scores adds recovery (the device's own score of today; ring.band from the vendor's own zones, WHOOP green from 67, yellow 34 to 66, red up to 33, null for other sources), medications (today's doses, line is the tally) and cycle (the CYCLE ring: ring.score the progress through the cycle, band null, line the cycle day, cycle { day, phase, nextStart }). The snapshot's scoreRings keeps resolving at most three known rings for builds that predate this. Draw shown and offer choices as given.",
  "practitioners.suggestions":
    "GET /api/practitioners/suggestions returns the practices (practice, location, phone, decrypted) and specialties the caller's own address book holds and, on the caller's own record, those of the address books shared with them for reading, own first, then newest first, at most 50 each, folded across case and spacing. Offer them while a practitioner is added; picking a practice fills its address and phone into the fields still empty.",
  "records.smart-health-card":
    "GET /api/health-cards says whether the instance can issue SMART Health Cards (issuer, refusal); POST /api/health-cards issues one over the caller's own lab results and vaccinations (labResultIds, vaccinationIds, 1 to 30) and answers the JWS and its shc:/ QR strings. Owner only; the key set is /.well-known/jwks.json.",
  "daily.morning":
    "GET /api/daily/morning returns the morning read: lead (rank 0 to 10, key, one sentence, language) chosen by fixed rules from the day's own readings, cards night and today_different with ring (score and band null unless fresh, asOfDay), up to three lines and sourceValues (device scores under the vendor's name and scale, no band), and scores.sleep / scores.readiness (ring, one line, href; null when the record has no such score) for the start page's score tiles beside DailyDigest.score.",
  "measurements.series-kinds":
    "GET /api/measurements/series takes kinds=a,b,c (at most 8, each once, the same days) in place of kind and answers { series: [...] }, one single-kind answer per kind in the order asked; kind alone keeps the single answer.",
  "devices.ignored-fields":
    "The POST /api/devices answer carries ignored: [{ field, code }] when it left an optional Live Activity field out instead of failing the registration: field is liveActivityPushToken, liveActivityStart, liveActivityTokens or liveActivityTokens[<index>]; code is devices.register.invalid_field for the shape, else the devices.push.<reason> a push-to-start statement was refused for. Absent when nothing was left out.",
  "insights.briefing-glucose":
    "The daily briefing's signalsOfDay and keyFindings rows may carry sourceMetric glucose (blood glucose), its figures and delta in the reader's glucose unit; before it the server dropped every such row.",
  "medication.side-effect-headache":
    "Medication side effects take entry HEADACHE (category COGNITIVE) on POST /api/medications/{id}/side-effects, and the list and the backup carry it.",
  "medication.side-effect-taxonomy":
    "GET /api/medications/{id}/side-effects carries data.taxonomy, the side effects this medication offers with their labels (set general or glp1), and entryLabel and notesUnreadable on every row; POST takes the entries SKIN_REACTION and OTHER (category GENERAL), OTHER only with a note (422 medication.sideEffect.noteRequired); the report leaf MEDICATION_SIDE_EFFECTS brings the entries per medication into the PDF, the shared view and the FHIR document.",
  "medication.low-stock-trigger":
    "GET /api/medications and GET /api/medications/{id} (and the create and edit answers) carry lowStockTriggerDays: max(lowStockRunwayDays, reorderLeadDays + one dose-interval) with the medication's own lead over the account default, null when the alert is off or nothing is consumed on a cadence; a row is low on stock when runwayDays <= lowStockTriggerDays.",
  "medication.minimum-stock":
    "POST /api/medications and PUT /api/medications/{id} take minimumStockDoses (whole doses, 1 to 1000; null clears, an omitted field leaves it), and GET /api/medications, GET /api/medications/{id} and the create and edit answers carry it with belowMinimumStock: true while fewer doses are left, until the stock is refilled. The server sends one MEDICATION_LOW_STOCK notification per refill for it, for a scheduled medication together with the days rule.",
  "medication.intake-backfill":
    "GET /api/medications/{id}/intake/backfill?from=&to= (local days YYYY-MM-DD, at most 90, ending by today) lists the open scheduled doses of the range, resolved on the server (count, stockUnits, slots[] with slotInstant and dayKey); POST with { from, to } records each as taken at its slot time, stock used once per dose, nothing twice on a repeat, no per-dose push.",
  "insights.score-origin":
    "RECOVERY_SCORE, STRESS_SCORE and STRAIN_SCORE values on GET /api/insights/derived carry origin (estimate | device | computed) and deviceSource (the measurement source of a device value, else null); the health score composite carries weights (one { id, weight } per counted pillar, summing to 1) and each snapshot healthScore.pillars row its weight (null when it did not count); every scored pillar carries its own band (green | yellow | red), resolved on the server: value.band on the score report's pillars (/api/analytics) and band on each snapshot healthScore.pillars row (null when it did not count).",
  "medication.efficacy-result":
    "GET /api/medications/{id}/efficacy carries targets[].result: { direction (lower | higher | unchanged | null), text }, the before/after comparison in one sentence in the reader's language.",
  "daily.asks":
    "GET /api/daily/digest carries asks: every row the start page asks today, often none (kind, tier safety | decision | due, itemKey, title, body, subject, exactly two actions with the primary first, learnMore), ranked on the server, never capped or folded; render as delivered, no card when empty. Later is dose.snooze:<medicationId> on a dose and ask.later:<dismissKey> on other reminders; the admin rows (push_relay, server_setup) come only to a browser session.",
  "daily.asks-compact":
    "DailyAsk.title is the thing asked about (a medication's name, a check-up, who a visit is with, a source, the plan) and DailyAsk.body its state in a few words (Overdue 8:00 AM; Visit tomorrow; Disconnected): a server-worded title at most 14 characters and a state at most 16 in every language, one line each beside the icon and the button pair on a 360 px phone; learnMore is always null. The web renders each ask as one list row: icon, title over the state line, Later and the primary at the row's end. A consent row (kind push_relay, CONSENT_ASK_KINDS) carries exactly No and Yes and is never set aside.",
  "integrations.overview":
    "GET /api/integrations/overview returns one row per data source and delivery channel: key, group (source | channel), setUp, status (active | error | off, null when not set up), reason (a connection-health reason, or not_connected | paused | switched_off | auto_disabled | sending_paused | delivery_failing), lastAt, offered and setupNote (own_credentials | null). Render status as it comes.",
  "setup.resolved-state":
    "GET /api/setup resolves where the person setup stands (status, currentStep, the pinned segments with their screens and statuses) and the setup rows (tasks: id, status todo | done | declined | warning, value, deadline with deadlineDate and deadlineTimeZone in the profile zone, count), firstRunOwed (the first-run gate), and the card's shown and dismissed state; PATCH /api/setup takes cardDismissed. PATCH /api/onboarding/answers confirms the flow itself once nothing is owed (confirm takes managedRecordId) and merges sources additively. Ids are closed lists; skip an unknown one. instance is null on a Bearer token.",
  "daily.scores-short-labels":
    "Each start-page score carries shortLabel, its short name for a tile from the score registry, worded in the response language: GET /api/daily/morning scores.sleep and scores.readiness, and GET /api/daily/digest score (the Health score). Render it as is; the web shows the same words.",
  "daily.asks-source-stalled":
    "GET /api/daily/digest asks may carry kind source_stalled (tier due, itemKey source_stalled:<source>): one per source that the SYNC_STALLED rule holds quiet now, never for a source with an error_reauth ask, never when its only module is off, and only while the sync category (sync_issue) is on. title is the provider's name, body the local days since its last delivery (3 days quiet), actions Open (sync.reconnect with href /settings/integrations#<source>, the source's card) and Later (ask.later:<dismissKey>).",
  "insights.scores-short-labels":
    "Every score payload carries shortLabel, the score's short name for a tile from the glossary's short form through the score registry, worded in the response language: GET /api/insights/derived and each GET /api/insights/derived/batch entry (null for a metric that is no HealthLog score), GET /api/insights/score-history, healthScore on GET /api/analytics, and on GET /api/dashboard/snapshot healthScore and each scoreRings entry (null on MED_COMPLIANCE). Render it as given, never a short name of the client's own.",
  "profile.insurance-number-country":
    "The profile (GET/PATCH /api/user/profile, PUT /api/auth/profile, GET /api/auth/me) carries insuranceNumberCountry (ISO 3166-1 alpha-2; a number stored without one is DE) and insuranceGroupNumber (US only, else null); GET /api/user/profile also carries insuranceNumberDisplay, the number in its country's form. insuranceNumber is checked under its country: DE KVNR, AT SVNR, CH AHV number, NL BSN and FR NIR by check digit, every other country 3 to 30 letters, digits, spaces, hyphens or dots as entered. A refused value comes back in rejectedFields with code invalid_kvnr, invalid_svnr, invalid_ahv, invalid_bsn, invalid_nir or invalid_member_id; a country change the stored number would fail is refused on insuranceNumberCountry. The FHIR Patient identifier uses the country's national system where one is verified, else type MB with no system, and a US group number rides Coverage.class (group).",
  "dashboard.tile-comparison-bands":
    "GET /api/dashboard/snapshot carries tiles.comparison: per ranged tile (weight, bp, pulse when it shows the resting heart rate) avg7 and avg30 as { band: good | fair | low | null, side: above | below | null }, placed in targetBands by the same rule as tiles.attention (bp is the side further from its band), and line, the deviation line in the response language, non-null only while tiles.attention[id] is range (the side of the latest value). Colour the comparison lines and show the line as served.",
  "dashboard.default-six-tiles":
    "GET /api/dashboard/snapshot carries tiles.defaultTiles: while the owner has not chosen the tiles, at most six widget ids (bp, pulse, sleep, steps, weight, mood, glucose, oxygenSaturation, hrv, respiratoryRate, bodyFat, vo2Max, then the rest, among the switched-on tiles with a reading from the last 90 days, an odd count included), and the published layout switches every other tile off, so tiles.order is that set; null once the owner chose (tilesCustomized, or any tile switched on or off against the default), and a chosen set shows whole. The layout carries tilesCustomized: send true with a save that changes a tile; the server marks an unmarked tile change too and keeps the stored tiles when a save sends the served set back. Show every tile in tiles.order (two to a row on a phone); there is no All values switch.",
  "health-connect.sync":
    "The Android Health Connect sync: POST /api/health-connect/pairing mints a one-time code (QR healthlog-sync://pair?server=…&code=…), POST /api/health-connect/pair exchanges it for a health-connect:write token bound to a Device, GET /api/health-connect/state answers the wanted types and limits, and POST /api/health-connect/batch takes records, aggregates and deletes with one result per item. Early preview.",
  "health-connect.pair-link":
    "On an Android browser the web page /settings/integrations#health-connect-app offers the pairing link itself to tap (Open app), beside the QR code, the server address and the one-time code. An app on the same phone can send the person to that page and is opened by the link with the code from POST /api/health-connect/pairing. Without this key the page shows the code only as a picture.",
  "health-connect.screen-time":
    "Screen time from the Android sync: GET /api/health-connect/state lists SCREEN_TIME_DAY in wantedAggregates, and POST /api/health-connect/batch takes one SCREEN_TIME_DAY aggregate per local day (totalMinutes, eveningMinutes, unlocks, categories, partial, computedAt, appLevel, and apps only with appLevel true). The day figures are the measurement types SCREEN_TIME, SCREEN_TIME_EVENING and PHONE_UNLOCKS; GET /api/screen-time?days= serves the days with their categories and, to the record's owner only, the apps. Over Bearer GET /api/measurements without a type leaves these three types out of its rows, its total and its aggregates, POST /api/measurements/delete-matching out of what it matches, GET /api/insights/correlations out of its pairs, GET /api/timeline out of availableSeries, and POST /api/insights/chat and GET /api/insights/chat/{id} leave screen_time and screen_time_evening out of metricSource.metrics and metricSource.counts, unless the request names this key in the X-HealthLog-Hero-Item-Kinds header; asked for by type they always come.",
  "nutrients.meal-codes":
    "The nutrient codes added in 1.51: chloride (mg), folic_acid (ug), trans_fat (g), unsaturated_fat (g) and energy_from_fat (kcal), which a Health Connect meal or a token brings, and choline (mg) and silicon (mg), which a supplement's composition or a token brings. POST /api/nutrients/batch takes them; a server without the key refuses the whole batch for one of them. Over Bearer GET /api/nutrients sends their rows only when the request names this key in the X-HealthLog-Hero-Item-Kinds header. Every row carries label, the nutrient's name in the response language, or null for a code without one: show it as given, else the app's own name, never the code.",
  "insights.score-detail-v2":
    "GET /api/insights/derived for READINESS, SLEEP_SCORE, HEALTH_SCORE, STRESS_SCORE and STRAIN_SCORE carries detail (ScoreDetail): the day's score, band and coverage, comparison.mean30, the 30-day window's daily values (days), the day's parts (components: key, value, weight, observed { value, unit, asOf, label }, usual { value }, valuesRoute) and the method as criteria rows (method: origin, inputs with weight and window, criteria with range and band, minimum, standard); a day=YYYY-MM-DD within the window picks the day. READINESS components and SLEEP_SCORE subScores carry observed and usual too. Render only these values; the method replaces the explanation prose.",
  "daily.ask-emergency-wallet":
    "GET /api/daily/digest asks may carry kind emergency_wallet (tier due, itemKey emergency_wallet:offer, ranked last): the reader's own emergency card holds something beyond the name and date of birth, emergencyCard.wallet.apple.state is available, no Wallet pass was ever made for the record, the offer was not set aside, the feature_offer switch (enabledHeroItemKinds) is on and Rest mode is off. title Emergency card, body Add to Wallet. Actions: Add (intent emergency_wallet.add, href /emergency-card#wallet for the web; the app opens its own add flow) and Later (ask.later:ask-later:<today>:emergency_wallet:offer, which holds the offer back for 7 local days, then it returns). A dismiss of emergency_wallet:offer itself is a no and ends the offer for good; making a pass writes the same key. GET /api/daily/morning card lines now carry href to the metric they name (its page, else /insights); a line that names no metric keeps null. The today_different card never repeats a reading the lead sentence states (the lead wins; the card moves on to the next finding or has one row fewer).",
  "nutrition.meals":
    "Meal entries as a food tracker logged them, a detail layer under the nutrient day totals (which stay the only source of sums and charts): POST /api/nutrition/meals/batch (cookie, wildcard or measurements:write Bearer; meals with externalId, occurredAt, endedAt, name, mealType and nutrients keyed by catalog code as { amount, unit }, plus deletes by externalId; per-entry inserted | updated | unchanged | skipped), GET /api/nutrition/meals?from&to, DELETE /api/nutrition/meals/{id}, and GET /api/nutrition/meals/{id}/after?hours=1|2|3|6 (heart rate, glucose and symptoms after the meal against the 30 minutes before). Behind the nutrients module.",
  "records.imaging":
    "Imaging exams: GET/POST /api/imaging and GET/PATCH/DELETE /api/imaging/{id}, one entry per exam with modality, day, side, body part, facility, requesting doctor, conclusion and the vault documents filed against it (documentIds); module key imaging on /api/auth/me.",
  "workouts.list-vocabulary":
    "GET /api/workouts carries, on the first page only (no cursor), sports (the account's sport types with their counts, most frequent first, over the whole history whatever the sport filter) and sources (the sources its workouts come from, most frequent first). Build the sport filter and the source list from them instead of from the loaded rows.",
  "activity.calendar-change":
    "GET /api/activity/calendar summary entries (ActivityPeriodComparison) carry change: completedValue against usualToDate as a signed fraction (0.18 = 18 % above the usual), null while either is null or the usual is zero. Show it as given; never derive it from the other fields. The calendar also serves measure, the measure its summary shows: the stored choice when the period has data for it, else the first of steps, activeMinutes and load with data, else null.",
  "settings.workouts-summary-layout":
    "GET and PUT /api/settings/module-list-layout know the workouts list, and every list's layout now resolves with summary and summaryMeasure (only the workouts page reads them): the layout accepts summary (boolean, the activity calendar on the workouts page; absent means shown) and summaryMeasure (steps, activeMinutes or load). Unknown keys are refused, so send them only when this key is listed.",
  "records.date-only-input":
    "Every date-only field a client writes (allergy onset, vaccination dose day, date of birth, a lab result or report date, the dates on a filed document, medication course and treatment-series days, an illness day log, the imaging exam day) accepts YYYY-MM-DD. Where such a field took an ISO instant before, the instant stays accepted: at UTC midnight or noon it names its UTC date, otherwise the day it falls on in the profile's zone. 'Not in the future' means not after today in the profile's zone, and a day stored in a timestamp column sits at 12:00 UTC.",
  "seizures.event-read":
    "GET /api/seizures/events/{id} answers one seizure of the record, whatever its age, shaped exactly as an entry of GET /api/seizures events (SeizureEvent, rescue doses included); 404 seizures.event.notFound for an id the record does not hold, the module refusal while the diary is off, READ on a shared record. Open a link to a seizure outside the diary's period through it.",
  "dashboard.hero-item-kinds-declared":
    "PUT /api/dashboard/widgets over Bearer keeps the stored state of every ask-only category in enabledHeroItemKinds (feature_offer) unless the request names it in the X-HealthLog-Hero-Item-Kinds header (comma-separated). A client that shows the feature-offer switch sends the header; one that does not know it can write back the rail kinds it knows without switching the offers off.",
  "measurements.bp-home-week":
    "The guided home blood pressure week, seven days of two readings each morning and evening: GET and POST /api/measurements/blood-pressure/home-week ({ startDay: today | tomorrow, morningHour 4 to 11, eveningHour 18 to 23, reminders }) and POST .../home-week/{id}/cancel answer data.week with every window's state and readings (counted, or the reason not), progress, nextStep while a second reading is due, and summary, whose means are present only once enough readings count; no overall.systolic means not enough yet. Show the values as given, never compare them with reference. Reminders are MEASUREMENT_REMINDER pushes with the iOS category BP_HOME_WEEK, bpHomeWeekId and bpHomeWeekSlot, no reminderId; plan none locally. GET /api/daily/digest asks may carry kind bp_week_offer (actions bp_week.start and ask.later:bp_week_offer:<id>, a no for 90 days), over Bearer only when the request names bp_week_offer in X-HealthLog-Hero-Item-Kinds. The doctor report carries bpHomeWeeks in every format while both blood-pressure leaves are selected.",
  "sleep.night-rating":
    "The person's own rating of a night, 1 very poor to 5 very good (Consensus Sleep Diary quality item): PUT /api/sleep/rating { date, rating } stores it per wake day (201 first, 200 replaced; 422 sleep.rating.future_night for a night after today, sleep.rating.too_old for one more than a year back), GET /api/sleep/night carries it as rating (null when unrated). Stored as a SLEEP_QUALITY_SELF measurement (MANUAL, externalId sleep-rating:<date>), removed by deleting that reading, part of no score. GET /api/daily/digest asks may carry kind sleep_rating (tier due, itemKey sleep_rating:<today>) once last night is in and unrated, only on the reader's own record and, over Bearer, only when the request names sleep_rating in X-HealthLog-Hero-Item-Kinds; three mornings left unanswered within 14 days (Later, or the question delivered in a digest response, a background fetch included, and the night not rated that day) with no night rated since pause it until the oldest leaves the window: title Last night, body its time asleep; actions Rate (intent sleep.rate, no href: the web opens the five faces in a sheet, the app its own) and Later (ask.later:ask-later:<today>:sleep_rating:<today>, until tomorrow). It follows the ask-only category sleep_rating in enabledHeroItemKinds (on for every account, stored layouts included, unless every category is off), which a Bearer save keeps unless named in X-HealthLog-Hero-Item-Kinds.",
  "sleep.pap-nights":
    "What a sleep apnea device (CPAP, APAP, bilevel) reports for a night, four measurement types with one value a night each: PAP_USAGE (minutes), PAP_AHI (events/h, the device's own index), PAP_LEAK (L/min) and PAP_PRESSURE (cmH2O). POST /api/measurements takes them alone or as an array with measuredAt at the end of the therapy; its local day names the night, the row carries externalId pap-night:<YYYY-MM-DD>, and the same night sent again replaces the value (200 instead of 201). A night without a row is unknown, never a night without the mask. The report leaves form their own group sleepApnea, GET /api/measurement-categories their own category sleepApnea. Over Bearer GET /api/measurements without a type (rows, aggregate and total) and POST /api/measurements/delete-matching leave the four types out unless the request names this key in the X-HealthLog-Hero-Item-Kinds header; asked for by type they always come. No model and no MCP client receives them.",
  "insights.vital-intraday":
    "GET /api/insights/intraday?kind=spo2|hrv&date=YYYY-MM-DD answers one local day of SpO2 or HRV readings in ten-minute buckets (hourly outside the dense raw window, resolution says which), from one source, the one the account's source order ranks first, with type and source named. HRV is the measure with more samples that day, the account's measure on a tie, never both; type names it. Draw the series as given.",
  "dashboard.saved-tile-order":
    "GET /api/dashboard/snapshot tiles.order is every switched-on tile in the layout's saved order (widgets[].order), nothing else: no tile moves up for tiles.attention, and widgets[].pinned is gone (never stored or served; a PUT that still sends it has it dropped, and it switches nothing). The chart row follows the same saved order. Show the tiles in tiles.order.",
  "measurements.batch-gzip":
    "POST /api/measurements/batch and POST /api/workouts/batch take a body with Content-Encoding: gzip; the byte limit (4 MiB, 5 MiB) holds for the decompressed body too. 413 <surface>.payload_too_large, 400 <surface>.gzip_invalid, 415 <surface>.encoding_unsupported with surface measurement.batch or workout.batch. The Idempotency-Key is compared over the bytes as sent.",
  "apple-health.record-origin":
    "POST /api/measurements/batch entries take sourceBundleId, deviceManufacturer, deviceModel (each at most 120 characters) and recordingMethod (AUTOMATIC, MANUAL, ACTIVE). The app and device are stored in externalSourceVersion as <app>|<device>; a duplicate completes a stored row that lacks them and never replaces a known part. An entry whose app belongs to a direct integration that already delivered the same reading answers duplicate with reason same_reading_other_source; when the sample came first, the integration's write retires it. A value the server cannot read is dropped, never refused.",
  "apple-health.glucose-meal-time":
    "POST /api/measurements/batch blood glucose entries take glucoseMealTime: postprandial is stored as glucoseContext POSTPRANDIAL, preprandial is accepted and stored without a context (just before a meal is not FASTING). A duplicate fills a stored context that is empty and unedited.",
  "workout.heart-rate-zones":
    "POST /api/workouts/batch APPLE_HEALTH entries take heartRateZones { source: system | user | app, zones: [{ zone, lowBpm?, highBpm?, seconds }] } with 3 to 9 zones, and GET /api/workouts/{id} returns them in the same shape, null without. A re-post attaches them to a stored workout that has none (enriched); invalid ones are left out, the workout is stored and its entry carries reason invalid_heart_rate_zones. Show them in place of zones when present.",
  "medication.slot-dose":
    "slotDose { dose, units, unit, differs, ambiguous } on every row of GET /api/medications/intake?scope=today, on every row and earlierSlots entry of GET /api/medications/{id}/dose-history and on complianceDisplay.currentDose, and nextDose beside nextDueAt on the medication list and detail: the amount of the plan the slot belongs to, by the plan's own weekday, interval, cycle and validity. dose, units and unit null with differs true: another amount than today's, point to the plan. Null is no slot or an amount that is not on record; never show the medication's dose in its place. doseTaken, the amount written with a dose or null, goes before it: on every row of the today list, and in intake on the dose history.",
  "medication.intake-edit-dose":
    "PUT /api/medications/{id}/intake/{eventId} takes doseTaken, the amount of a taken dose (free text, 1 to 50 characters): null takes it off, absent keeps it. It changes no stock. A server without the key ignores the field and answers 200, so offer the field only with it.",
  "medication.dose-history-earlier-slots":
    "GET /api/medications/{id}/dose-history?earlierSlots=true adds earlierSlots: [{ at, timeOfDay }], the scheduled slots in the window from before the medication's createdAt that no recorded row answers, never one before a course began. They stay out of rows and are never missed; a dose logged for one with scheduledFor or forceSlotInstant counts for it. It also adds openDoses: [{ at, timeOfDay, missedAfter, slotDose }], the unanswered doses a take in the window can still count for, from an earlier day too, and the open dose of a plan counted from the last one. Without the parameter the fields are absent.",
  "care.treatment-series-conditions":
    "A treatment series links any number of conditions: POST and PATCH /api/treatment-series take episodeIds (replace semantics, up to 100, every id a live condition of the caller or a 404), and every series read carries conditions[] in link order. The single episodeId on writes and condition on reads are deprecated and stay until 1.53 at the earliest.",
  "day.weather":
    "GET /api/day/{date} carries weather (DayWeather) for the record's owner while the environment module is on and the day has a stored row: temperature { unit, min, max }, precipitation { unit, total }, pressureSwingHpa, airQuality { european, us } (each { value, band } or null; absent while air quality is off or the day was not covered) and flags { hotNight, veryPoorAir, highPollen }, in the account's units. Absent otherwise; hide a null figure, never show it as zero.",
  "vaccinations.lot-expiry":
    "The vaccination routes take and return lotExpiresOn, the expiry date of the batch as printed beside the lot number (YYYY-MM-DD, null clears it; an expired batch is accepted). A server without the key refuses the request with 422.",
  "workouts.delete-any-source":
    "DELETE /api/workouts/{id} removes a workout of any source and HealthLog remembers it: a later sync or batch of the same workout answers skipped with reason deleted_in_healthlog. A server without the key refuses a synced workout with 409 workout.delete.synced_source.",
  "workouts.healthkit-activity-type":
    "POST /api/workouts/batch entries take healthKitActivityType (HKWorkoutActivityType.rawValue); the server derives the sport from it, and sportType counts only for a type it does not know. A stored Apple Health workout sent earlier without it learns its activity when it is sent again. A server without the key ignores the field.",
  "apple-health.wheelchair":
    "POST /api/measurements/batch takes HKQuantityTypeIdentifierPushCount (count) and HKQuantityTypeIdentifierDistanceWheelchair (m) as stats: day totals, stored as WHEELCHAIR_PUSHES (up to 100000 a day) and WHEELCHAIR_DISTANCE (up to 300000 m a day).",
  "profile.date-format-slashes":
    "PATCH /api/user/profile takes dateFormat DMY_SLASH, day-month-year with slashes (dd/MM/yyyy), beside AUTO, DMY (dots), MDY and YMD. Every read that carries dateFormat carries dateFormatExact, the stored value: read that first. dateFormat answers DMY for the slashed format. A server without the key refuses DMY_SLASH.",
  "workouts.surfing-climbing":
    "surfing (with kitesurfing and windsurfing) and climbing are values of sportType, in POST /api/workouts/batch and every workout read; they used to arrive as other or crossTraining. Stored workouts whose source names the activity move over, updated_at with them. A server without the key refuses either value in a batch with 422, so send other there.",
  "profile.week-start":
    "PATCH /api/user/profile takes weekStart (AUTO | MONDAY | SATURDAY | SUNDAY) and GET /api/auth/me carries it with weekStartDay, the ISO weekday (1 = Monday, 7 = Sunday) the server's weekly figures start on. Fold week buckets on weekStartDay; under AUTO a calendar may follow the device region.",
  "settings.vaccinations-group-by":
    "GET and PUT /api/settings/module-list-layout know the vaccinations list with groupBy: category (by vaccine, the default) or none (every dose by date, newest first). A server without the key refuses the list, so send it only when the key is listed.",
  "labs.marker-unit-change":
    'A lab marker\'s own unit changes with its stored values: PUT /api/biomarkers/{id} with a new unit answers 422 biomarkers.unit.locked with meta.conversion { from, factorNeeded, value, converted } and meta.readingCount; ask, then send it again with unitConversion { from, factor? }. Send unit beside value or valueText (and sourceReferenceLow/High) on POST /api/labs and PUT /api/labs/{id}, and numbersUnit beside lowerBound, upperBound or units on PUT /api/biomarkers/{id}: the unit the numbers were typed in. One the marker had before is converted; a bound (<0.5) keeps the one it names. For 30 days after a change a new reading without unit is stored with unit "" and served with unitMissing true: say so where the unit stands, leave it off the chart, and let PUT /api/labs/{id} with unit alone name it. A changed value, bound or factor without one is refused with 409 biomarkers.unit.moved. A server without the key refuses unit on PUT of a linked reading with 422 labs.update.linkedFieldsImmutable.',
  "labs.marker-units":
    "A lab marker takes readings in further units: PUT /api/biomarkers/{id} takes units [{ unit, factor }] (at most 10, replaces the whole set; factor is how much of the marker's own unit one of it is), and the marker reads and the scan's rows (markerUnits) carry them. A reading in such a unit is stored converted. A server without the key drops units without an error.",
  "encounters.questions":
    "A visit carries questions ([{ id, text, done }], in order, at most 50 of 500 UTF-16 units) and questionsRevision on GET /api/encounters, GET /api/encounters/{id} and every visit write response. Write one at a time (POST /api/encounters/{id}/questions, PATCH and DELETE /api/encounters/{id}/questions/{questionId}), which keeps what another device wrote, or replace the list on PATCH /api/encounters/{id} with the questionsRevision it was edited from (required with questions, else 422; 409 encounter.questions-changed when stale). Writable while the visit is PLANNED, kept afterwards (409 encounter.questions-locked). The report leaf VISIT_QUESTIONS prints open questions at the start of the PDF, the FHIR document, the package and a share link: those of the visit named by encounterId on POST /api/export/health-record and POST /api/share-links, and without encounterId it prints none; no stored selection carries the leaf. externalId (optional, 1 to 128, the client's own key, unique per visit) on the POST makes a repeat answer 200 with the question already there, however late it comes, and 410 encounter.question.deleted_in_healthlog when that question was deleted since. A native client is offered VISIT_QUESTIONS in GET /api/meta/capabilities once it names this key in X-HealthLog-Hero-Item-Kinds on that request.",
  "medication.topical":
    "deliveryForm takes and serves TOPICAL, on the skin, in POST and PUT /api/medications and every medication read, and the dose unit applications means an amount nobody weighed: such a medication takes nothing from the supply, stockUnitsRemaining, stockDosesRemaining and runwayDays are null, GET /api/medications/{id}/inventory carries summary null and items with unitsRemaining null until the pack is used up (0; send markAsUsedUp true). A pack is recorded without unitsTotal, and its contents stay unknown (unitsTotal null, and no stock figure, no days, no notice) also once the dose counts again, until a PATCH sends unitsRemaining, which then counts as both; under applications a number above 0 only takes a used-up pack back, as a full one; unitsTotal is served only where a request gave it. Over Bearer all of this comes only when the request names this key in the X-HealthLog-Hero-Item-Kinds header: without it deliveryForm is OTHER, dose (also in GET /api/emergency-card and GET /api/insights/comprehensive) and the dose of each schedule and each archived plan are worded in the response language, unitsTotal is null too, and a PUT that sends deliveryForm OTHER back keeps TOPICAL.",
  "mental-health.wording":
    "GET /api/mental-health/wording?locale= (an app language, required; 422 otherwise) answers { language, instruments }: the text of PHQ9, GAD7, WHO5 and SCI word for word, each with validated, source (validated entries only), attribution, stems, items, anchors (by group, then by score) and, for PHQ9, functional. language is the language the text is in, not the one asked for: zh-CN answers en. Behind the mentalHealth module, READ on mind for a shared record. Show the text and the attribution as given, and say so beside an entry with validated false. An answer above 0 on PHQ9 items[8] shows the crisis card whatever the total.",
  "labs.ocr-printed-name":
    "POST /api/labs/ocr/commit rows take printedName, the name the report prints when analyte was retyped; the marker the row goes to (biomarkerId, or an existing marker analyte names) remembers it as another spelling. PATCH /api/documents/inbound/{id}/facts/{factId} keeps the same name of a retyped OBSERVATION as data.printedLabel (read-only), and the confirm remembers it by the same rule. A printed name is never remembered when it says less than the marker's own name (pH for a marker pH (urine), Bilirubin for Bilirubin, direct), is another marker's own name, is another analyte in the catalog or already reaches another marker through it, or goes to two markers in one save, and neither is one that already answered to a marker when no biomarkerId was chosen; rememberAlias false switches it off per row. The answer does not say whether a name was remembered: read aliases on GET /api/biomarkers.",
  "nutrition.meal-source-deletions":
    "A meal deleted through deletes of POST /api/nutrition/meals/batch comes back when the same source sends it again: it answers updated with its old id, instead of skipped deleted. A meal deleted in HealthLog (DELETE /api/nutrition/meals/{id}) still answers skipped deleted for good. Meals deleted through deletes before the server kept the origin come back too where its audit log proves who deleted them.",
  "nutrition.meal-replaces":
    "Every result of POST /api/nutrition/meals/batch but skipped carries state, an opaque name for what the meal now holds, and an entry takes an optional replaces: the state this device last got for the meal, a list of up to four when an answer got lost, or null when it holds none. An entry that would take a nutrient or part of one out of the stored meal answers skipped with reason would_lose_nutrients unless it names the stored state; settled for the device, which neither sends it again nor remembers it as sent. Without the field an entry replaces the meal whole and the reason never comes.",
  "clinical-records.vital-signs":
    "POST /api/labs/fhir-batch takes recordType: vital_sign on a record, for HKClinicalTypeIdentifierVitalSignRecord, and stores it as measurements of the source CLINIC. Beside inserted, duplicate, skipped and failed it answers updated (a corrected record replaced its earlier version) and removed (a withdrawn one), and externalIds, the ids to send to DELETE /api/measurements/by-external-ids with source CLINIC when HealthKit reports the record deleted. A server without the key reads the record as a lab result (skipped, not_lab) and refuses source on the delete with 422.",
  "measurements.stats-deletion-computed-at":
    "DELETE /api/measurements/by-external-ids takes an optional computedAt (ISO 8601): when the phone found the stats: rows of the list empty. A stats: total or heart-rate window sent later with an earlier computedAt answers skipped with reason stale instead of bringing the row back, and a row computed after it is not deleted. Without the key the field is refused with 422.",
  "nutrients.computed-at":
    "POST /api/nutrients/batch accepts an optional computedAt (ISO 8601) per entry; a day total computed earlier than the stored one answers skipped with reason stale, and without computedAt the last write wins.",
  "nutrients.replaces":
    "POST /api/nutrients/batch accepts an optional replaces per entry: the total this device last sent for the day, a list of up to four when an answer got lost and either may be stored, or null when it never sent one. An entry lower than the stored total answers skipped with reason lower_than_stored unless the stored one equals one of them; settled for the device, which neither sends it again nor remembers it as sent. Without the field the last write wins and the reason never comes.",
  "mutations.create-retry":
    "These ten writes honour Idempotency-Key: POST /api/mood/tags/custom, POST /api/mood/tags/groups, POST /api/seizures/types, POST /api/coach/reminders, POST /api/coach/suggested-actions, POST /api/environment/travel, POST /api/managed-profiles, POST /api/measurement-reminders/{id}/satisfy, POST /api/measurement-reminders/{id}/complete and POST /api/measurement-reminders/{id}/skip. A repeat with the same key and body within 24 hours writes nothing and gets the first answer again, with X-Idempotent-Replay: true; a different body is a new write; while the first request still runs the repeat answers 409 with X-Idempotent-Replay: false. One key per action of the person, kept over its retries: the three reminder actions have no body, so a key per reminder would swallow the next real one. Two creates behave differently, because their answer holds a secret that is never stored: a repeat of POST /api/share-links or POST /api/mcp/tokens creates nothing and answers 409 idempotency.already_created with meta.id, the row that exists, and X-Idempotent-Replay: true; do not send it again, load the list.",
  "insights.glp1-plateau-medication":
    "GET /api/insights/glp1-plateau names the medication the finding is about as plateau.medicationId (never null while plateau is not): show it on that medication's page only. At most one finding, for the GLP-1 medication whose dose changed last; a medication whose course is over has none.",
  "medication.schedule-revision-rhythm":
    "Every entries[] element of GET and POST /api/medications/{id}/schedule-revisions and PATCH .../{revisionId} carries the phase's rhythm beside its times: rrule, rollingIntervalDays, daysOfWeek, cyclicOnWeeks and cyclicOffWeeks, each present and null when not set, in the names and encoding of the medication's schedules, and rhythmUnreadable: every field null means every day only while it is false; when true say the rhythm cannot be read. PATCH keeps the phase's rhythm, dose and label and takes the period alone when timesOfDay is left out; POST adds a daily phase.",
  "measurements.series-day-totals":
    "GET /api/measurements/series with kind steps (or steps among kinds) carries dayTotals: { day, value, source } per local day, oldest first, exactly days local days with today included, one source per day by the person's source order, a day without a reading absent, a source whose day adds up to 0 giving way to one that counted something. Build day values from it, never by adding up points. change compares the first and the last finished day, today left out.",
  "mood.entry-sections":
    "GET /api/mood/tags and GET /api/mood/tags/layout carry entrySections (stateOfMind, work, contacts, leisure, events, linkedDay, details, each { key, visible }, in the person's order) and entrySliders (a1 to a5, { key, visible }): what a mood entry shows below the tags, resolved over the defaults. PUT /api/mood/tags/layout takes either list and keeps every field it is not sent. A hidden section still shows when editing an entry that holds something in it.",
  "measurements.stats-replaces":
    "POST /api/measurements/batch accepts an optional replaces on a stats:<HKQuantityTypeIdentifier>:<YYYY-MM-DD> day total: the total this device last sent for the day, a list of up to four when an answer got lost and either may be stored, or null when it never sent one. A total lower than the stored one answers skipped with reason lower_than_stored unless the stored one equals one of them. Without the field the last write wins and the reason never comes; hourly sums and heart-rate windows ignore it.",
  "auth.session-ends-at":
    "Every answer with refreshTokenExpiresAt (password, passkey, second factor, single sign-on and web handoff, password change, POST /api/auth/refresh) carries sessionEndsAt, ISO 8601 in UTC: when this sign-in ends for good. It stays the same across renewals; after it a refresh answers 401 and the person signs in again. The server setting REFRESH_TOKEN_MAX_LIFETIME_DAYS decides the length, so read the newest answer.",
  "nutrients.water-set-zero":
    "POST /api/nutrients/water with mode set takes amountMl 0 and removes the hand-entered total, so undoing the day's only entry leaves the day unrecorded, not recorded as 0; the total of another source stays, and the answer carries amount 0. Before, 0 was refused with 422. mode add still needs at least 1.",
  "checkups.recommendations":
    "GET /api/measurement-reminders/recommendations answers { country, missing, items, hidden }: the officially recommended check-ups that apply to the record, by the chosen country (DE, US or off). An item carries id, cadence, minAge, maxAge, condition, intervalDays (what the create form opens with, null for a one-time check-up) and source { label, url }; word the name from id (for cervical_cancer from the methods in cadence too) and the line from the fields. missing names the profile fields (birthDate, sex) without which nothing is listed. POST /api/measurement-reminders takes recommendationId, which takes the item off the list until that reminder is deleted (a reminder named exactly like it in the account's language does too), and may leave out both intervalDays and rrule when anchorDate is given: a reminder due once. Put an item away through hiddenRecommendations and choose the country through recommendationCountry (null follows the account language) of the vorsorge list on PUT /api/settings/module-list-layout. A server without the key refuses these fields.",
};
