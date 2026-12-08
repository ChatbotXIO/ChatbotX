import type { EncryptedData } from "@chatbotx.io/encryption"
import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core"
import type { z } from "zod"
import {
  type RoutingRolesSnapshot,
  type WhatsappCallHoursSnapshot,
  type WhatsappCallRecordingMode,
  type WhatsappCallTranscriptionMode,
  whatsappCallRecordingModes,
  whatsappCallTranscriptionModes,
  type whatsappRegistrationErrorSchema,
  whatsappRegistrationStatuses,
} from "../partials"
import { metaCapiSetupAuditColumns } from "../partials/meta-capi-setup"
import {
  bigintAsString,
  sharedColumns,
  timestampConfig,
} from "../partials/shared"
import { userModel } from "./auth-user"
import { flowModel } from "./flow"
import { inboxModel } from "./inbox"
import { workspaceModel } from "./workspace"

export type IntegrationWhatsappRegistrationError = z.infer<
  typeof whatsappRegistrationErrorSchema
>

/**
 * Enforces that a Meta phone number backs exactly one integration.
 *
 * Exported so callers can recognise this specific collision: the table has
 * more than one unique index, and this one means "already connected" rather
 * than a bug.
 */
export const WHATSAPP_PHONE_NUMBER_UNIQUE_CONSTRAINT =
  "IntegrationWhatsapp_phoneNumberId_key"

export const whatsappRegistrationStatus = pgEnum(
  "whatsappRegistrationStatus",
  whatsappRegistrationStatuses.options as [string, ...string[]],
)

export const whatsappCallRecordingMode = pgEnum(
  "whatsappCallRecordingMode",
  whatsappCallRecordingModes.options as [string, ...string[]],
)

export const whatsappCallTranscriptionMode = pgEnum(
  "whatsappCallTranscriptionMode",
  whatsappCallTranscriptionModes.options as [string, ...string[]],
)

export const integrationWhatsappModel = pgTable(
  "IntegrationWhatsapp",
  {
    ...sharedColumns,
    auth: jsonb().notNull(),
    phoneNumberId: text().notNull(),
    wabaId: text().notNull(),
    businessId: text().notNull(),
    name: text().notNull(),
    displayPhoneNumber: text().notNull().default(""),
    coexistEnabled: boolean().notNull().default(false),
    /**
     * Local mirror of Meta's `calling.status`, written only after Meta accepts
     * the change — the webhook path can't afford a Graph round-trip per
     * `connect`, so inbound ringing is gated on this instead. NULLABLE:
     * `null` means never mirrored and defers to Meta; only `false` refuses a call.
     */
    callingEnabled: boolean(),
    /**
     * Mutes only the INBOUND side: calls still ring out from the inbox, but a
     * `connect` webhook is rejected instead of ringing agents. Defaults to on,
     * so only an explicit opt-out disables it.
     */
    inboundCallsEnabled: boolean().notNull().default(true),
    /**
     * Local mirror of Meta's `calling.call_hours`, written only after Meta
     * accepts the change. `null` means no schedule — calls accepted at any
     * time. Mirrored for the same reason as `callingEnabled`: the webhook path
     * has to decide without a Graph round-trip.
     */
    callHours: jsonb().$type<WhatsappCallHoursSnapshot>(),
    /** Auto-record WhatsApp calls for this number. */
    callRecordingEnabled: boolean().notNull().default(false),
    /** Days a call recording is kept before `purgeExpiredCallRecordings` deletes it. */
    callRecordingRetentionDays: integer().notNull().default(90),
    /** Opt-in: whether recordings for this number are transcribed. */
    callTranscriptionEnabled: boolean().notNull().default(false),
    /** Recording pipeline mode for this number's VoIP calls. */
    callRecordingMode: whatsappCallRecordingMode()
      .$type<WhatsappCallRecordingMode>()
      .notNull()
      .default("metaNative"),
    /** Transcription pipeline mode for this number's VoIP calls. */
    callTranscriptionMode: whatsappCallTranscriptionMode()
      .$type<WhatsappCallTranscriptionMode>()
      .notNull()
      .default("metaNative"),
    /**
     * Meta announcement language code (e.g. `en_US`) played to the customer
     * when `metaNative` recording/transcription is enabled — from Meta's
     * supported-announcement-languages table. Null until configured; the caller
     * falls back to `en_US`.
     */
    callAnnouncementLanguage: text(),
    /**
     * The `purpose` string (<=250 chars) sent on Meta's per-call
     * `recording`/`transcription` opt-in objects. A single shared value covers
     * both — when both are enabled, Meta plays one combined announcement built
     * from the `recording` object's `purpose`/`announcement_language`.
     */
    callRecordingPurpose: text(),
    /**
     * Send policy for Pix payment-request buttons: `true` sends them with
     * `flow_type: APPSWITCH` (Pix with redirect — only for businesses Meta has
     * onboarded), `false` omits it so the buyer copies and pastes the code.
     */
    pixRedirectEnabled: boolean().notNull().default(false),
    coexistAiReadsSyncedHistory: boolean().notNull().default(false),
    isCoexist: boolean().notNull().default(false),
    platformType: text().notNull().default(""),
    historyDeclined: boolean().notNull().default(false),
    hasCapiScope: boolean().notNull().default(false),
    capiScopeCheckedAt: timestamp(timestampConfig),
    datasetId: text(),
    capiAccessToken: jsonb().$type<EncryptedData>(),
    capiDisconnectedAt: timestamp(timestampConfig),
    // Meta Events Manager "test_event_code": while set, every CAPI event for
    // this integration is routed to the dataset's Test Events view.
    capiTestEventCode: text(),
    ...metaCapiSetupAuditColumns,
    registrationStatus: whatsappRegistrationStatus()
      .notNull()
      .default("pending_verification"),
    registrationError: jsonb().$type<IntegrationWhatsappRegistrationError>(),
    verificationCodeRequestedAt: timestamp(timestampConfig),
    tokenRefreshError: text(),
    // Flow started when Meta hands a conversation to this app (control_passed).
    handoverResumeFlowId: bigintAsString().references(() => flowModel.id, {
      onDelete: "set null",
      onUpdate: "cascade",
    }),
    /**
     * This app's Conversation Routing roles on the number, as Meta last
     * reported them (`GET /{phone_number_id}/routing_roles`). `null` = never
     * checked. Tells whether this app is the escalation partner (the only role
     * that may `take`).
     */
    routingRoles: jsonb().$type<RoutingRolesSnapshot>(),
    /**
     * Set when Meta rejects a `take` with 2494191 (this app does not hold
     * `escalation`); automatic take-back stays off until a roles refresh shows
     * `escalation` and clears it. `null` = not suspended.
     */
    autoTakeSuspendedAt: timestamp(timestampConfig),
    workspaceId: bigintAsString()
      .notNull()
      .references(() => workspaceModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
    inboxId: bigintAsString()
      .notNull()
      .references(() => inboxModel.id, {
        onDelete: "cascade",
        onUpdate: "cascade",
      }),
  },
  (table) => [
    foreignKey({
      name: "IntegrationWhatsapp_capiSettingsUpdatedById_User_id_fkey",
      columns: [table.capiSettingsUpdatedById],
      foreignColumns: [userModel.id],
    })
      .onDelete("set null")
      .onUpdate("cascade"),
    index("IntegrationWhatsapp_capiSettingsUpdatedById_idx")
      .on(table.capiSettingsUpdatedById)
      .where(sql`${table.capiSettingsUpdatedById} IS NOT NULL`),
    uniqueIndex("IntegrationWhatsapp_inboxId_key").using(
      "btree",
      table.inboxId.asc().nullsLast(),
    ),
    index("IntegrationWhatsapp_workspaceId_idx").using(
      "btree",
      table.workspaceId.asc().nullsLast(),
    ),
    // account_update webhooks arrive keyed by WABA id only.
    index("IntegrationWhatsapp_wabaId_idx").using(
      "btree",
      table.wabaId.asc().nullsLast(),
    ),
    index("IntegrationWhatsapp_handoverResumeFlowId_idx").using(
      "btree",
      table.handoverResumeFlowId.asc().nullsLast(),
    ),
    // A Meta phone number can back exactly one integration platform-wide.
    // The application already enforces this before insert, but that check and
    // the insert are separated by network calls, so only the database can close
    // the race. Doubles as the lookup index for `findConnectedPhoneNumberIds`.
    uniqueIndex(WHATSAPP_PHONE_NUMBER_UNIQUE_CONSTRAINT).using(
      "btree",
      table.phoneNumberId.asc().nullsLast(),
    ),
    check(
      "IntegrationWhatsapp_registrationStatus_error_consistent",
      sql`("registrationStatus" <> 'failed' OR "registrationError" IS NOT NULL)
      AND ("registrationStatus" <> 'registered' OR "registrationError" IS NULL)`,
    ),
  ],
)
