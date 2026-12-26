/**
 * Two-ended models whose coverage the structural check cannot ATTRIBUTE, with
 * the reason each defeats it.
 *
 * Not an exemption from being carried — every model here is carried, and the
 * round-trip test proves it by seeding a row, exporting, emptying the account
 * and reading the row back out of the restore. It is an exemption from being
 * proven by reading source text, and it exists so the limit is written down in
 * one place instead of showing up as a green check that means nothing.
 *
 * A model earns a line here only when a same-file grep genuinely cannot tell
 * two tables apart. The guard beside this file checks that each one is covered
 * by the round trip, so naming a model here moves the burden of proof rather
 * than dropping it.
 */
export const STRUCTURALLY_UNATTRIBUTABLE: Readonly<Record<string, string>> = {
  IllnessSymptomLink:
    "Read out through `dayLogSymptomInclude`, a shared include constant in `src/lib/illness/dto.ts` that names `symptomLinks` with no query beside it. `symptomLinks` is also `CycleDayLog`'s field for `CycleSymptomLink`, so the name alone cannot say which table a line is about, and the parent that would disambiguate it — `IllnessDayLog` — is reached transitively through the episode's `dayLogs` include in another file. Deleting the illness branch from the restore route left the old check green on the strength of the cycle write; the round trip is what notices now.",
};

/**
 * Deliberately excluded, with the reason. These are the entries most likely to
 * be argued with later, so each says what it would cost to include.
 */
export const NOT_IN_BACKUP_MODELS: Readonly<Record<string, string>> = {
  SeizureClusterAlert:
    "Which seizure clusters already sent their notification; a restore holds no news to send.",
  // Provider credentials and handshake state.
  WithingsConnection:
    "An OAuth grant bound to this deployment's client registration. Restored elsewhere it is a dead token that makes the integration look connected while it silently fails — the exact shape of defect this release is about.",
  WithingsOAuthState:
    "A CSRF nonce for a handshake that is valid for minutes and is already over by the time any backup is read.",
  WhoopConnection:
    "An OAuth grant bound to this deployment's client registration; on another host it is a dead token that reads as connected.",
  WhoopOAuthState:
    "A CSRF nonce for a handshake that is valid for minutes and is already over by the time any backup is read.",
  WhoopConnectTicket:
    "A single-use ticket that binds one connect attempt to one browser; spent or expired long before a restore.",
  FitbitConnection:
    "The removed Fitbit integration's grant, emptied by migration 0503 and kept one release for rollback safety; it holds no row to back up.",
  FitbitOAuthState:
    "The removed Fitbit integration's handshake ledger, emptied by migration 0503 and kept one release for rollback safety; it holds no row to back up.",
  GoogleHealthConnection:
    "An OAuth grant bound to this deployment's client registration; on another host it is a dead token that reads as connected.",
  GoogleHealthOAuthState:
    "A CSRF nonce for a handshake that is valid for minutes and is already over by the time any backup is read.",
  McpOAuthConnection:
    "A grant issued to a client that was registered against this instance.",
  DocumentSourceConnection:
    "A person's API token for their Paperless-ngx or Papra instance. A backup file is not a credential store, same reasoning as ApiToken; and restored on another host it would point at an address that host's operator never allowed in DOCUMENT_SOURCE_ORIGINS. The documents imported through it are carried with the vault; reconnecting takes one form.",
  IntegrationStatus:
    "A ledger of what this deployment's syncs did. Restoring it onto another host would assert a sync history that host never had.",
  IntegrationWatch:
    "What this host's integration watchdog observed and which operator incidents it announced. Restored elsewhere it would assert silences and alerts that host never saw.",

  // Credentials and device identity.
  ApiToken:
    "Bearer credentials. A backup file is not a credential store, and a leaked file must not become a set of working tokens.",
  Device:
    "An APNs token identifying one install on one phone. Restored elsewhere it addresses a device that will never receive from this host.",
  PushSubscription:
    "A Web Push endpoint issued by one browser for one origin. Another host cannot send to it. On this host it is still valid after a restore, which leaves it in place.",
  NotificationChannel:
    "Carries channel secrets (Telegram chat binding, ntfy topic). Same reasoning as ApiToken, and like it left in place by a restore on this host.",
  // Bound to one channel by a hard foreign key, and the channel is excluded
  // right above, so on another host there is nothing for a carried preference
  // to point at. On this host the channel and its preferences stay through a
  // restore.
  NotificationPreference:
    "Per-event choices, each bound to one notification channel by a foreign key. The channel is excluded above, so on another host a carried preference would address a channel that does not exist there; on this host a restore leaves the channel and its preferences in place.",
  UserKnownDevice:
    "A device-recognition ledger. Restoring it would pre-trust devices on a host that has never seen them.",
  StepUpElevation:
    "Proof that a second factor was satisfied minutes ago. Carrying it would let a restored file re-grant an elevation nobody performed.",

  // Ledgers whose meaning is local to the deployment.
  PushAttempt:
    "A 90-day delivery ledger for this host's sends. Restoring it onto another host would assert sends it never made.",
  NotificationEvent:
    "A local notification dedup anchor. Restoring it onto another host would suppress reminders and safety notices that host still owes.",
  NotificationEgressAuthorization:
    "A short-lived, deployment-local Guardian egress ledger. It retains no notification content, credentials, or deduplication key, and its outcome is observation rather than authorization; restoring it would nevertheless carry stale send history to a host that must recheck the live grant before every send. Exclude it so a backup never exports notification-derived privacy metadata or makes a restored host reason from another host's delivery work.",
  AuditLog:
    "An append-only record of actions taken on this instance. Merging one instance's audit trail into another's would make the trail untrue.",
  CoachUsage:
    "Spend metering against this operator's own AI budget. Restoring it would charge one instance's consumption against another instance's cap.",
  ProviderHealth:
    "What this host observed when it called its providers. Another host has its own network, keys and rate limits, so the observation does not transfer.",
  IdempotencyKey:
    "Replay protection for requests this host already answered. Restoring it would suppress a legitimate new request.",
  DataBackup:
    "The backup catalogue itself. A backup that contains the list of backups is a recursion with no reader.",
  DataBackupChunk:
    "The pieces a stored backup is kept in. They are that backup, not part of the account's record, and a backup that contained its own pieces would be the same recursion.",
  BackupRestoreJob:
    "The record of a restore this host ran from one of its own stored copies. It names a backup row that exists only in this database, so carrying it would describe a restore the receiving host never performed.",
  OffhostBackupState:
    "When this host last put this account's copy in this operator's bucket, and how big it was. It describes one deployment's relationship with one bucket, so restoring it elsewhere would assert an off-host copy that host has never written.",
  MeasurementFoldRepair:
    "That this host's one-time fold repair has recomputed the account's hourly and daily means, which lets the compaction-tombstone purge delete the tombstones the repair reads. It describes this database, not the file: a restore of a file exported before the repair ran writes back the means and tombstones of that moment, so the restore removes the row and the repair runs again before anything is purged.",
  BackupPassAttempt:
    "When this host's backup passes last started and finished this account, kept so a pass the process died under is taken last next time and named on the backups page. It describes this deployment's own runs, so restoring it elsewhere would report an interrupted run that host never had, or hide one it did.",
  AiJobFailure:
    "Why this host's latest background AI work of one kind stopped for the account (a provider down, a chain with nowhere to go), kept until the next success. It describes this deployment's own runs and providers, so restoring it elsewhere would report a failure that host never had.",
  DocumentAiRun:
    "A ticket for one background read (a document read with AI, a lab scan), deleted an hour after it finishes. The document and the committed rows travel; the ticket does not, and a restored run would point at a worker job that does not exist on the receiving host.",
  DocumentSourceAlias:
    "Further import source keys that were answered with an already stored document because the bytes matched. The next import run writes the same alias again the moment it meets the same bytes, so a restore loses nothing a re-run does not rebuild. A deleted document's aliases travel as import-ledger entries (`DocumentImportKey`), which is what they mean once the document is gone.",
  ImportJob:
    "A job record pointing at an uploaded file that the backup does not carry, so restoring it would resurrect a task with nothing to work on.",
  HealthConnectRemoteSource:
    "A sealed WebDAV credential to another system, and a fetch schedule of this host. Restored elsewhere the credential would start reading a folder on a host the person never set up; they enter it again.",
  HealthConnectPhoneFigure:
    "What each paired Android phone last counted for a day, kept to weigh one phone's total against another's. The figure shown is the measurement or nutrient row, which travels; the phones and their ids belong to this host, and the next sync fills this in again.",
  HealthConnectReread:
    "What this host asked its paired Android phones to read again. A request to phones another host does not have; a restore writes its own.",
  HealthKitTypeSync:
    "When each HealthKit type last arrived on this host and how. Diagnostic state the next sync rebuilds; restored elsewhere it would claim deliveries that host never received.",
  ManagedProfileHandover:
    "A one-time handover link: a credential, minted by a guardian and shown once. Restoring it would bring back a link that was used, withdrawn or expired, and only its hash exists to carry anyway. Same reasoning as `InviteToken`.",
  InviteToken:
    "The instance's registration ledger, minted by the operator rather than by the person, and already declared instance-scoped by the wipe plan. Restoring one account's backup must not re-open a registration code the operator retired, and the creator relation is the only thing that makes this look account-scoped at all. It surfaced here when the classification check learned to read a relation by type instead of by field name.",
  MedicationIntakeReplacedOutcome:
    "Keys of dose writes whose outcome somebody replaced, and the skip an undo may put back. It only answers requests already on their way (`src/lib/medications/scheduling/replaced-outcome.ts`); the dose itself, with what it holds now, is in the backup. After a restore a request sent before the backup and repeated later is judged as a new one, as with `IdempotencyKey`.",
  MedicationIntakeImportJob:
    "A job record pointing at an uploaded dose-history file that is not carried in the backup, so restoring the job would resurrect a task with nothing to work on.",
  TelegramPromptContext:
    "Records which reminder a Telegram reply refers to, keyed by a message id in one chat on one bot. Meaningless against any other chat, and the conversation it belongs to is not carried either.",

  // Sharing and outbound links.
  AccountGrant:
    "Live authorization over another person's health record. A backup is a snapshot of DATA, and rolling data back is a decision the owner's admin makes; rolling an authorization back is a decision nobody makes — the grant an owner revoked on Tuesday would come back alive out of Monday's file, silently, with no notification and nobody aware that access resumed. Every credential-shaped row in this file is excluded for that reason (ApiToken, TrustedDevice, StepUpElevation, UserKnownDevice) and a share link for the closest one (ClinicianShareLink). The cost is stated rather than hidden: after a disaster restore, sharing is OFF and the owner has to invite again and the delegate has to accept again. That is the fail-safe direction — access lost, never access resumed — and re-consenting after a restore is the correct amount of ceremony for handing someone your health record a second time.",
  ClinicianShareLink:
    "A live URL handed to a practice. Restoring it would resurrect a link the account may have revoked deliberately — and it points at a host that may not be this one.",
  CycleCalendarFeed:
    "A live calendar-feed URL (#1350): a credential a calendar provider polls, stored only as its hash. Restoring it would bring back a link the owner may have revoked or rotated, and it names a host that may not be this one. After a restore the owner turns the subscription on again and re-adds the new link.",
  CareCalendarFeed:
    "A live calendar-feed URL for visits and dates coming due: a credential a calendar provider polls, stored only as its hash. Excluded for the cycle feed's reason: restoring it would bring back a link the owner may have revoked, naming a host that may not be this one. After a restore the owner turns the subscription on again.",
  EmergencyCardLink:
    "The emergency card's QR links (v1.49): a credential printed on a card, stored only as its hash, and from v1.50 the link of an Apple Wallet pass, whose raw token is stored sealed so the pass can draw its QR code again. Restoring either would bring back a link the owner may have revoked, and a backup must never carry a credential that opens the card. After a restore the owner makes a new link and prints the card again, and adds the pass again.",
  WalletPass:
    "An Apple Wallet pass of the emergency card (v1.50): a credential like the card's link, whose QR code is its own link. Restoring it would bring back a pass the owner may have withdrawn, pointing at a host that may not be this one, and its link is not carried either. After a restore the owner adds the pass to Wallet again.",
  WalletPassRegistration:
    "A device that asked Apple Wallet for updates of a pass, with the device's push token. It belongs to a pass that is not carried, and the token addresses a phone on behalf of this host only.",
  ClinicianShareLinkDocument:
    "Names which documents a share link exposed. Without the link it grants nothing, and with it, it would re-expose files through a URL the account may have revoked.",

  // Transient notification bookkeeping.
  MoodReminderDispatch:
    "A per-day record of whether this host already sent today's prompt. The next day writes its own, and a restored one would suppress a send.",
  TelegramScheduledDeletion:
    "A pending delete addressed at message ids in one chat on one bot. Those ids mean something else, or nothing, anywhere the messages do not exist.",
  TelegramReminderMessage:
    "Message ids in one chat on one bot, used to edit or clean up a sent reminder. They address messages that a restored instance never sent.",
  RecommendationFeedback:
    "Feedback on generated recommendations that are themselves DERIVED. Restoring the feedback without the item it judged leaves an orphan.",
};
