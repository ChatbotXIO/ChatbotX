import type { TemporaryFileErrorCode } from "@chatbotx.io/database/partials"
import type { MacroBinding as MetaMacroBinding } from "@chatbotx.io/integration-meta-business-agent"

/**
 * The closed value lists of the agent's public contracts. Kept apart from the
 * services that map them (their modules reach Redis, the database and Meta's
 * client) so a request schema, and the UI that imports it, can read them without
 * pulling the server into a client bundle.
 */

/** Meta's limit for one number's allowlist; a 21st add is a 400. */
export const MAX_TEST_NUMBERS = 20

export const AUDIENCES = ["everyone", "testNumbersOnly"] as const

export const FOLLOW_UP_DELAYS = [
  "5m",
  "15m",
  "30m",
  "1h",
  "2h",
  "8h",
  "24h",
] as const

export const HANDOFF_MESSAGE_MODES = ["default", "aiWritten", "custom"] as const

export const WEBSITE_STATUSES = [
  "waitingToStart",
  "reading",
  "stillReading",
  "ready",
  "readyNoData",
  "failed",
  "unknown",
] as const

/**
 * A crawl Meta has run for longer than this, counted from the site's creation or
 * its last crawl, is shown as `stillReading`: Meta can sit in `in_progress` for
 * hours with no pages read, and its docs give no time limit.
 */
export const WEBSITE_SLOW_READING_MS = 60 * 60 * 1000

/** The upload states the public API reports (stable: the stored states map onto them). */
export const FILE_UPLOAD_STATUSES = [
  "awaitingUpload",
  "queued",
  "processing",
  "outcomeUnknown",
  "completed",
  "failed",
] as const

/** Why an upload failed, as the public API reports it; `expired` is the stored `expired` status. */
export const FILE_UPLOAD_ERROR_CODES = [
  "targetUnavailable",
  "retriesExhausted",
  "fileChanged",
  "expired",
  "objectMissing",
  "sizeMismatch",
  "fileTooLarge",
  "contentRejected",
  "accessDenied",
  "notReady",
] as const satisfies readonly (TemporaryFileErrorCode | "expired")[]

export const FILE_ROW_STATUSES = [
  "added",
  "uploading",
  "outcomeUnknown",
  "failed",
] as const

export const CONNECTOR_PROTOCOLS = ["http", "mcp"] as const
export const API_KEY_LOCATIONS = ["header", "query", "body"] as const
export const USER_AUTH_INJECTION_LOCATIONS = [
  "body",
  "headers",
  "path",
  "query",
] as const
export const CONNECTOR_STATUSES = [
  "active",
  "pendingOauth",
  "expired",
  "error",
] as const
export const MCP_SYNC_STATES = ["ready", "pending", "error"] as const
export const CONNECTOR_AUTH_TYPES = [
  "none",
  "apiKey",
  "oauthClientCredentials",
  "other",
] as const

export const TOOL_METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH"] as const
export const TOOL_SCALAR_TYPES = [
  "string",
  "integer",
  "number",
  "boolean",
] as const
export const TOOL_TEST_OUTCOMES = ["succeeded", "failed", "unknown"] as const

/** What Meta fills in from the conversation, by its macro id. One row per documented macro. */
export const CONVERSATION_FIELD_BY_MACRO = {
  WHATSAPP_PHONE_NUMBER: "customerPhone",
  WHATSAPP_PHONE_NUMBER_NATIONAL: "customerPhoneNational",
  WHATSAPP_IDENTITY_HASH: "customerIdentityHash",
  WHATSAPP_CURRENT_STATUS_ID: "currentStatusId",
  WHATSAPP_BSUID: "customerBsuid",
  USER_MESSAGE: "customerMessage",
  WHATSAPP_CONVERSATION_ID: "whatsappConversationId",
  WHATSAPP_MESSAGE_ID: "whatsappMessageId",
  INSTAGRAM_IGSID: "instagramUserId",
  INSTAGRAM_CONVERSATION_ID: "instagramConversationId",
  REQUEST_ID: "requestId",
} as const satisfies Record<MetaMacroBinding["macro"], string>

/** The conversation fields a tool binding may name, in the macro table's order. */
export const TOOL_CONVERSATION_FIELDS = Object.values(
  CONVERSATION_FIELD_BY_MACRO,
) as [
  (typeof CONVERSATION_FIELD_BY_MACRO)[MetaMacroBinding["macro"]],
  ...(typeof CONVERSATION_FIELD_BY_MACRO)[MetaMacroBinding["macro"]][],
]

export const BUDGET_UNITS = ["tokens", "aiReplies"] as const
export const BUDGET_SCOPES = ["businessPortfolio", "perConversation"] as const
export const BUDGET_WINDOWS = ["1d", "7d", "14d", "30d"] as const

/** How many days each window spans. */
export const BUDGET_WINDOW_DAYS = {
  "1d": 1,
  "7d": 7,
  "14d": 14,
  "30d": 30,
} as const satisfies Record<(typeof BUDGET_WINDOWS)[number], number>

const MS_PER_DAY = 86_400_000

/** The campaign period counted inclusively, as Meta does (2 to 10 December spans 9 days). */
export const spanInDays = (startDate: string, endDate: string): number =>
  Math.round((Date.parse(endDate) - Date.parse(startDate)) / MS_PER_DAY) + 1

export const STEP_KINDS = ["model", "tool"] as const
export const STEP_STATUSES = ["success", "error", "timeout"] as const

export const REPLY_MONITORING_STATES = ["available", "unavailable"] as const

export const NO_REPLY_CHATS_DEFAULT_LIMIT = 25
export const NO_REPLY_CHATS_MAX_LIMIT = 100
