import type {
  AI_SERIES_ENDED_CODE,
  AI_SERIES_LIMIT_REACHED_CODE,
  OWN_DATES_LIMIT_CODE,
  PLAN_DRAFTS_IN_PROGRESS_CODE,
  PLAN_ITEM_NOT_EDITABLE_CODE,
  PLAN_NO_FREE_SLOT_CODE,
  PLAN_NOTHING_TO_DRAFT_CODE,
  PLAN_START_INVALID_CODE,
  PLAN_START_PAST_CODE,
} from "@chatbotx.io/business"
import type { adsSyncErrors } from "@chatbotx.io/business/ads-sync/errors"
import { conversionsErrors } from "@chatbotx.io/business/conversions/error-table"
import { BROADCAST_PLAN_LIMIT_CODE } from "@chatbotx.io/business/errors"
import { metaConversionsErrors } from "@chatbotx.io/business/meta-conversions/error-table"
import type { CONTACT_SYNC_ERROR_CODES } from "@chatbotx.io/database/partials"
import {
  ATTACHMENT_UPLOAD_INVALID_CODE,
  adAccountNotReadyDataSchema,
  attachmentUploadInvalidDataSchema,
  broadcastPlanLimitDataSchema,
  CHANNEL_POST_SHARE_REFUSED_CODE,
  channelPostShareRefusedDataSchema,
  contactSyncAlreadyRunningDataSchema,
  contactSyncCooldownDataSchema,
  contactSyncMappingInvalidDataSchema,
  IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE,
  imagesNotSupportedOnChannelDataSchema,
  MEDIA_LIBRARY_FILE_INVALID_CODE,
  mediaLibraryFileInvalidDataSchema,
  PRODUCT_MESSAGE_UNRESOLVABLE_CODE,
  productMessageUnresolvableDataSchema,
  REVIEW_UNAVAILABLE_CODE,
  reviewUnavailableDataSchema,
} from "@chatbotx.io/database/partials"
import type { ErrorMap } from "@orpc/server"
import { z } from "zod"
import {
  TRANSLATION_API_ERRORS,
  type TRANSLATION_NOT_SENT_CODE,
  TRANSLATION_NOT_SENT_ERROR,
} from "@/features/translation/schema/errors"
import { DENIAL_MESSAGES } from "@/lib/workspace/authorize-workspace-access"

type ContactSyncErrorCodes = typeof CONTACT_SYNC_ERROR_CODES

const notFound = {
  message: "Resource not found",
  status: 404,
}

type ErrorDefinition = { code: string; status: number; message: string }

/**
 * Declares failures a business module defines (a table of `{ code, status,
 * message }`) under the code the service throws, with the status and message it
 * throws, so the spec cannot drift from the service (oRPC treats a declared code
 * with another status as undeclared).
 */
export const declareBusinessErrors = <
  TTable extends Record<string, ErrorDefinition>,
>(
  table: TTable,
  keys: readonly (keyof TTable)[],
): ErrorMap =>
  Object.fromEntries(
    keys.map((key) => {
      const { code, status, message } = table[key]
      return [code, { message, status }]
    }),
  )

/** A range that starts before the 13 months of raw history, or ends before it starts. */
export const conversionRangeErrors = declareBusinessErrors(conversionsErrors, [
  "invalidRange",
  "rangeTooOld",
])

const businessError = {
  message: "An error occurred while processing your request",
  status: 400,
}

const broadcastPlanLimit = {
  message: "Broadcast exceeds the workspace plan limits",
  status: 403,
  data: broadcastPlanLimitDataSchema,
}

/**
 * A product message that cannot be sent as asked. `data.reason` says why, so an
 * agent can branch on it instead of parsing the message.
 */
export const productMessageUnresolvable = {
  message: "The product message cannot be sent",
  status: 422,
  data: productMessageUnresolvableDataSchema,
}

/**
 * A post that cannot be sent into the conversation. `data.reason` says why
 * (removed, another inbox's, a kind or channel that cannot send it, no link).
 */
export const channelPostShareRefused = {
  message: "The post cannot be sent",
  status: 422,
  data: channelPostShareRefusedDataSchema,
}

/**
 * The conversation's channel can't carry the message's images (Threads,
 * Instagram/TikTok comment replies) or not that many (a Messenger comment
 * reply takes one). `data.reason` and `data.max` say which.
 */
export const imagesNotSupportedOnChannel = {
  message: "The channel can't send these images",
  status: 422,
  data: imagesNotSupportedOnChannelDataSchema,
}

/**
 * An `attachments[].uploadId` of a send cannot be used. `data.uploadId` and
 * `data.reason` say which and why (never claimed on a refusal, except
 * `alreadyUsed`, which is final).
 */
export const attachmentUploadInvalid = {
  message: "The attachment upload cannot be sent",
  status: 422,
  data: attachmentUploadInvalidDataSchema,
}

/** A file registered in the Media Library that is missing, empty or over 50 MB. */
export const mediaLibraryFileInvalid = {
  message: "The file cannot be kept in the Media Library",
  status: 422,
  data: mediaLibraryFileInvalidDataSchema,
}

/** A manual or API send into a Voice conversation: a call carries no typed messages. */
export const voiceSendNotSupported = {
  message: "Messages can't be sent into a voice call",
  status: 422,
}

/** A manual or API send to an SMS contact who has not opted in. */
export const smsOptInRequired = {
  message:
    "This contact has not opted in to SMS. Messages and flows can't be sent to them from the Inbox or the API until an automation opts them in, such as a flow with the Set SMS Opt-In step triggered by their own text or run on another channel.",
  status: 422,
}

/** A manual or API send with an attachment into an SMS conversation. */
export const smsAttachmentsNotSupported = {
  message:
    "SMS can only send text. Remove the attachment and send the text alone.",
  status: 422,
}

export const STRUCTURED_ERROR_CODES: ReadonlySet<string> = new Set([
  BROADCAST_PLAN_LIMIT_CODE,
  REVIEW_UNAVAILABLE_CODE,
  PRODUCT_MESSAGE_UNRESOLVABLE_CODE,
  CHANNEL_POST_SHARE_REFUSED_CODE,
  IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE,
  ATTACHMENT_UPLOAD_INVALID_CODE,
  MEDIA_LIBRARY_FILE_INVALID_CODE,
  // Literals checked against the code table at compile time only: no
  // module-scope read of a value a narrow test mock may leave out.
  "contactSyncMappingInvalid" satisfies ContactSyncErrorCodes["mappingInvalid"],
  "contactSyncAlreadyRunning" satisfies ContactSyncErrorCodes["alreadyRunning"],
  "contactSyncCooldown" satisfies ContactSyncErrorCodes["cooldown"],
  "translationNotSent" satisfies typeof TRANSLATION_NOT_SENT_CODE,
  "feedNotParseable",
  "templateInvalid",
  // A refused retry or resend carries the stable `data.reason`.
  "notRetryable" satisfies typeof metaConversionsErrors.notRetryable.code,
  // A refused sample row of an import carries its outcome and the stable code of why.
  "conversionImportSampleRowRefused",
  "mediaJobInProgress",
  // The ad network that needs a reconnect: `data.network`.
  "adsReconnectRequired",
  // The ad account state that stops a create or retry: `data.reason`.
  "adAccountNotReady",
  "aiVideoDailyLimit",
  "aiVideoDisabled",
  "aiVideoNotConnected",
  "pageProfileRebuildTooSoon",
  "mediaKindUnavailable",
  "aiNotConnected",
  "factsChanged",
  "approvalRequired",
  "aiSeriesLimitReached" satisfies typeof AI_SERIES_LIMIT_REACHED_CODE,
  // A System User token the caller can fix: Meta's code, the missing permissions, the app id.
  "metaTokenForAnotherApp",
  "metaTokenInvalid",
  "metaTokenMissingScopes",
  "metaAppCredentialsInvalid",
  "metaOwnAppInUse",
  // An ad sync or rediscovery asked too soon, or a sync while one runs: `data.retryAfterSeconds`.
  "adsSyncCooldown" satisfies typeof adsSyncErrors.syncCooldown.code,
  "adsSyncInProgress" satisfies typeof adsSyncErrors.syncInProgress.code,
  "adsRediscoveryCooldown" satisfies typeof adsSyncErrors.rediscoveryCooldown.code,
])

/**
 * A loose schema for oRPC's own `BAD_REQUEST` issue shape. `validateORPCError`
 * replaces `error.data` with the parsed value of this schema, so it must
 * accept (not strip) whatever zod's issue format actually emits — including
 * extras like `code` — or a defined 400 would lose data a plain thrown error
 * kept.
 */
const validationIssue = z.looseObject({
  message: z.string(),
  path: z
    .array(
      z.union([
        z.string(),
        z.number(),
        z.looseObject({ key: z.union([z.string(), z.number()]) }),
      ]),
    )
    .optional(),
})

/**
 * Errors every public procedure can throw via shared middleware/interceptors
 * (auth, workspace-token auth, rate limiting) — attached once to the public
 * oRPC stacks in `@/orpc` so every public route inherits them without a
 * per-router `.errors()` call. Keyed on the runtime `code` each throw site
 * actually uses; `orpc-error-helper.ts` must not import `@/orpc` itself
 * (circular).
 */
export const commonApiErrors = {
  UNAUTHORIZED: {
    message: "Authentication required",
    status: 401,
  },
  INVALID_CHATBOT_TOKEN: {
    message: "Invalid or missing workspace API token",
    status: 401,
  },
  FORBIDDEN: {
    message: "You do not have permission to perform this action",
    status: 403,
  },
  WORKSPACE_SELECTION_REQUIRED: {
    message: "Workspace selection is required",
    status: 400,
  },
  trialExpired: {
    message: DENIAL_MESSAGES.trialExpired,
    status: 403,
  },
  macLimitReached: {
    message: DENIAL_MESSAGES.macLimitReached,
    status: 403,
  },
  /**
   * oRPC's input-schema rejection, after `mapKnownOrpcErrors` remaps it from
   * the raw `BAD_REQUEST`/400 (see `toKnownOrpcError` in `@/orpc`). Declared
   * here rather than per-router because *every* route with an `.input()` can
   * throw it, including the 22 mutation routes that previously declared only
   * the business-level `validation` code and so emitted an undocumented 422.
   */
  invalidRequestData: {
    message: "Input validation failed",
    status: 422,
    data: z.looseObject({ issues: z.array(validationIssue) }),
  },
  /** Business-level validation, via `validationException` in @chatbotx.io/business. */
  validation: {
    message: "Validation error",
    status: 422,
  },
  /**
   * The default code of a `ChatbotXException` thrown without one (status 400).
   * `toKnownOrpcError` forwards that code as-is, so without this entry every
   * such rejection on a public route was returned as an undeclared error
   * (`defined: false`). Routes with an expected, specific failure still throw
   * and declare their own code.
   */
  systemError: {
    message: "The request could not be processed",
    status: 400,
  },
  tooManyRequests: {
    message: "Too many requests",
    status: 429,
  },
  INTERNAL_SERVER_ERROR: {
    message: "An unexpected error occurred",
    status: 500,
  },
} satisfies ErrorMap

/**
 * Thrown by `apiIdempotencyMiddleware` on any route a caller may send
 * `Idempotency-Key` to — every non-GET/HEAD public route. These are spread
 * into write-shaped sets instead of `commonApiErrors`, which also feeds read
 * routes where the middleware returns early.
 */
export const possibleIdempotencyErrors = {
  idempotencyKeyInvalid: {
    message: "Idempotency-Key must be 1-255 characters",
    status: 422,
  },
  idempotencyKeyReused: {
    message: "This Idempotency-Key was already used with a different request",
    status: 422,
  },
  idempotencyKeyConflict: {
    message: "A request with this Idempotency-Key is still in progress",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnFindingResource = {
  notFound,
  businessError,
} satisfies ErrorMap

/** Refused when the owner has fewer messages left than the action costs (a download 1, a publish 50 per page). */
const postMessageQuotaExceeded = {
  message:
    "This account does not have enough messages left for this action. Upgrade the plan or wait for the next billing period.",
  status: 429,
}

/** A download that consumes a message is refused when the owner has none left. */
export const possibleErrorsOnExportingResource = {
  ...possibleErrorsOnFindingResource,
  postMessageQuotaExceeded,
} satisfies ErrorMap

export const possibleErrorsOnListingResource = {
  businessError,
} satisfies ErrorMap

/**
 * A count that outruns its statement timeout answers 503 `countTimeout`
 * (`countTimeoutException` in `@chatbotx.io/business`); the caller retries
 * with `countMode: "bounded"`.
 */
const countTimeout = {
  message: "Counting took too long",
  status: 503,
} as const

export const possibleErrorsOnCounting = {
  businessError,
  countTimeout,
} satisfies ErrorMap

/**
 * A report that outruns its statement timeout answers 503 `reportTimeout`
 * (`reportTimeoutException` in `@chatbotx.io/business`); the caller retries
 * with a shorter date range or a narrower channel.
 */
const reportTimeout = {
  message: "The report took too long",
  status: 503,
} as const

export const possibleErrorsOnReporting = {
  businessError,
  reportTimeout,
} satisfies ErrorMap

/**
 * Per-router sets carry only what varies by operation shape. The auth,
 * rate-limit, and both validation codes come from `commonApiErrors`, attached
 * once to the public stacks in `@/orpc` — never re-declare them here.
 */
export const possibleErrorsOnCreatingResource = {
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnCreatingBroadcast = {
  // A `templateParams` template that is not in the workspace.
  notFound,
  businessError,
  broadcastPlanLimit,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * A product, category, vendor, discount code or order mirrored from a
 * connected external store — Shopify or WooCommerce, named in `data.store` —
 * (or any create while the store source is one): it is changed on that
 * store. `externalStoreManagedException` in
 * `packages/business/src/external-store/errors.ts`.
 */
export const externalStoreManagedErrors = {
  externalStoreManaged: {
    message:
      "Managed in the connected Shopify or WooCommerce store; change it there and it syncs here",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnMutatingResource = {
  notFound,
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `leadConnector.testRequest`: a CRM failure is data, not one of these. */
export const possibleErrorsOnTestingLeadConnector = {
  ...possibleErrorsOnMutatingResource,
  leadConnectorContactNotAllowed: {
    message:
      "Testing with a contact needs permission to see contacts' email and phone",
    status: 403,
  },
  leadConnectorContactRequired: {
    message: "Pass contactId: the field values contain {{variables}}",
    status: 422,
  },
  leadConnectorSecretVariable: {
    message: "A test cannot send the API key variable",
    status: 422,
  },
  leadConnectorVariableNotAllowed: {
    message:
      "Without the automation scope, a test may only use the contact's profile variables and custom fields",
    status: 403,
  },
} satisfies ErrorMap

/** Zalo ZNS templates: an OA Zalo refuses ZNS for answers `permission: "denied"`. */
export const possibleErrorsOnListingZnsTemplates = {
  ...possibleErrorsOnListingResource,
  // An id that is not a Zalo channel of the workspace.
  notFound,
} satisfies ErrorMap

/** Order confirmation templates: a bad entry is a 422 naming it. */
export const possibleErrorsOnSettingOrderMessageTemplates = {
  ...possibleErrorsOnMutatingResource,
} satisfies ErrorMap

/** TikTok Events reads. */
export const possibleErrorsOnReadingTiktokEvents = {
  ...possibleErrorsOnListingResource,
} satisfies ErrorMap

/** TikTok Events writes: TikTok must accept the token for the pixel. */
export const possibleErrorsOnMutatingTiktokEvents = {
  ...possibleErrorsOnMutatingResource,
  tiktokPermissionDenied: {
    message:
      "TikTok refused the access token for this pixel; generate a new one in Events Manager",
    status: 422,
  },
} satisfies ErrorMap

/** Messenger comment helper connect link: the page already holds its limit of helper accounts. */
export const possibleErrorsOnStartingCommentHelperConnect = {
  ...possibleErrorsOnMutatingResource,
  helperAccountLimitReached: {
    message:
      "The page already has the most helper accounts it may hold; remove one first",
    status: 400,
  },
} satisfies ErrorMap

/** `conversations.markOrder` / `unmarkOrder`: only a comment conversation carries the mark (`orderMarkNotSupportedException`). */
export const possibleErrorsOnMarkingOrder = {
  ...possibleErrorsOnMutatingResource,
  orderMarkNotSupported: {
    message: "Only a comment conversation can be marked as an order created",
    status: 422,
  },
} satisfies ErrorMap

/** A review conversation refuses every action but a public reply (`reviewActionNotSupportedException`). */
export const reviewActionNotSupported = {
  message: "This action is not supported in a review conversation",
  status: 422,
}

/** A review cannot be replied to; `data.reason` says why (`reviewUnavailableException`). */
export const reviewUnavailable = {
  message: "The review cannot be replied to",
  status: 409,
  data: reviewUnavailableDataSchema,
}

/** The conversation's contact inbox is not the review's inbox (`reviewInboxMismatchException`). */
export const reviewInboxMismatch = {
  message: "The inbox does not match the inbox of this review",
  status: 422,
}

/** `messages.create` into a review conversation: guards of `createOutgoing`. */
export const possibleErrorsOnReviewReply = {
  reviewActionNotSupported,
  reviewUnavailable,
  reviewInboxMismatch,
  reviewReplyTargetRequired: {
    message:
      "A reply in a review conversation must name the message it answers",
    status: 422,
  },
  reviewReplyTargetInvalid: {
    message:
      "The message to reply to is not a comment of this review conversation",
    status: 422,
  },
} satisfies ErrorMap

/** `reviews.reply`: the review is missing, removed, disconnected or has no message to answer; every guard of `createOutgoing` still applies to the queued reply. */
export const possibleErrorsOnReplyingToReview = {
  ...possibleErrorsOnCreatingResource,
  notFound,
  ...possibleErrorsOnReviewReply,
  [IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE]: imagesNotSupportedOnChannel,
} satisfies ErrorMap

/** `messages.delete` / `edit` / `changeAttributes` on a message of a review conversation the provider owns (the review message; an incoming comment's text; our own reply's like or hide). */
export const possibleErrorsOnModeratingReviewMessage = {
  reviewMessageNotModeratable: {
    message: "This message of a review conversation cannot be changed",
    status: 422,
  },
} satisfies ErrorMap

/** `conversations.syncMessages`: a second sync of the same inbox is refused while one runs. */
export const possibleErrorsOnSyncingMessages = {
  ...possibleErrorsOnMutatingResource,
  messageSyncInProgress: {
    message: "The messages of this conversation are already syncing",
    status: 409,
  },
} satisfies ErrorMap

/** A post topic name is unique per workspace: `postTopicService` answers `topicNameTaken`. */
const topicNameTaken = {
  topicNameTaken: {
    message: "A topic with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingPostTopic = {
  ...possibleErrorsOnCreatingResource,
  ...topicNameTaken,
} satisfies ErrorMap

export const possibleErrorsOnMutatingPostTopic = {
  ...possibleErrorsOnMutatingResource,
  ...topicNameTaken,
} satisfies ErrorMap

/** An expired plan or trial refuses what spends money or creates posts (invariant 14). */
const workspaceBlockedError = {
  workspaceBlocked: {
    message: "This workspace's plan or trial has expired",
    status: 402,
  },
} satisfies ErrorMap

/** Neutral: a workspace is also frozen by its reseller or by its contact limit. */
export const API_CHANNEL_BLOCKED_MESSAGE =
  "This workspace cannot process messages right now"

/** The API channel refuses a write its worker would drop. */
export const possibleErrorsOnWritingToApiChannel = {
  ...possibleErrorsOnCreatingResource,
  workspaceBlocked: {
    ...workspaceBlockedError.workspaceBlocked,
    message: API_CHANNEL_BLOCKED_MESSAGE,
  },
} satisfies ErrorMap

/** What every paid Posts AI call can answer; the guard and the provider map onto these codes. */
const postAiCallErrors = {
  businessError,
  ...workspaceBlockedError,
  ...possibleIdempotencyErrors,
  aiPlatformCreditsExhausted: { status: 402, message: "No AI credits left." },
  aiNeedsReconfiguration: {
    message:
      "The AI integration was refused: it is missing or disabled, its key is invalid, or its account has no credit or reached a spend limit",
    status: 409,
  },
  aiRequestInProgress: {
    message: "An AI writing request is already running",
    status: 409,
  },
  aiKeyReused: {
    message: "This idempotency key was already used with a different request",
    status: 422,
  },
  aiRateLimited: { message: "Too many AI writing requests", status: 429 },
  aiDailyLimitReached: {
    message: "The AI limit for today is reached",
    status: 429,
  },
  aiTimeout: { message: "The AI model did not answer in time", status: 504 },
  aiProviderError: { message: "The AI provider failed", status: 502 },
  aiEmptyOutput: { message: "The AI model returned no text", status: 502 },
} satisfies ErrorMap

const fixDataSchema = z.object({
  fix: z.string().describe("What the caller can do next."),
  url: z
    .string()
    .optional()
    .describe(
      "The page in the app that fixes it, such as Settings > Integrations.",
    ),
})

/** `DestinationChoiceError` (`toKnownOrpcError` emits `data`): the destinations the caller can name instead. */
const destinationChoiceDataSchema = fixDataSchema.extend({
  options: z
    .array(
      z.object({
        channel: z.string().describe("The channel, such as `facebook`."),
        id: z.string().describe("Send this id to pick the destination."),
        name: z.string(),
      }),
    )
    .describe(
      "The destinations to choose from: the ones that share the name, or every connected one.",
    ),
})

/** Choosing where a post goes: `resolveDestinations` answers these codes, each with a `fix`. */
const destinationChoiceErrors = {
  notFound,
  destinationAmbiguous: {
    message: "More than one destination has this name",
    status: 422,
    data: destinationChoiceDataSchema,
  },
  destinationUnmatched: {
    message: "No destination matches this name",
    status: 422,
    data: destinationChoiceDataSchema,
  },
  noDestinationReady: {
    message: "No destination is ready to publish",
    status: 422,
    data: destinationChoiceDataSchema,
  },
} satisfies ErrorMap

const aiNotConnectedError = {
  aiNotConnected: {
    message: "No AI integration is connected",
    status: 409,
    data: fixDataSchema,
  },
} satisfies ErrorMap

/** Writing post text with AI: `generatePostText` answers these codes. */
export const possibleErrorsOnGeneratingPostText = {
  ...postAiCallErrors,
  ...aiNotConnectedError,
} satisfies ErrorMap

/** The AI studio's model calls (ideas, openings, drafts, auto draft, the one-call draft post). */
export const possibleErrorsOnStudioAi = {
  ...postAiCallErrors,
  ...destinationChoiceErrors,
  ...aiNotConnectedError,
} satisfies ErrorMap

/** `research`: the AI in use has no web search of its own (OpenAI, Claude and Gemini do). */
export const possibleErrorsOnResearch = {
  ...possibleErrorsOnStudioAi,
  researchUnavailable: {
    message:
      "The AI in use cannot search the web; choose an OpenAI, Claude or Gemini model for writing",
    status: 409,
  },
} satisfies ErrorMap

/** `createDraftPost`: without `prompt`, the page has too little for the AI to choose a topic. */
export const possibleErrorsOnCreatingDraftPost = {
  ...possibleErrorsOnStudioAi,
  needsBusinessDescription: {
    message:
      "The page has too little information for the AI to choose a topic: send a prompt, or describe what the business sells",
    status: 422,
  },
} satisfies ErrorMap

/** What a content plan answers when a line or the plan cannot change: `socialPostPlanService` raises these codes. */
const planConflictErrors = {
  planDraftsInProgress: {
    message: "Drafts are already being written for a plan of this workspace",
    status: 409,
  },
  planItemNotEditable: {
    message: "This line is being written or was already drafted",
    status: 409,
  },
  planNoFreeSlot: {
    message: "No posting time is free in this period",
    status: 422,
  },
  planNothingToDraft: {
    message: "No line of this plan is waiting for a draft",
    status: 422,
  },
  planStartInPast: {
    message: "The start date of the plan is already over",
    status: 422,
  },
  planStartInvalid: {
    message: "The start date is not a real day, or is more than a year ahead",
    status: 422,
  },
} satisfies ErrorMap &
  // Keyed by the codes `socialPostPlanService` raises: a rename there fails here.
  Record<
    | typeof PLAN_DRAFTS_IN_PROGRESS_CODE
    | typeof PLAN_ITEM_NOT_EDITABLE_CODE
    | typeof PLAN_NO_FREE_SLOT_CODE
    | typeof PLAN_NOTHING_TO_DRAFT_CODE
    | typeof PLAN_START_INVALID_CODE
    | typeof PLAN_START_PAST_CODE,
    unknown
  >

/** Adding an own date: the workspace keeps at most 50 (`workspaceOccasionService`). */
export const possibleErrorsOnSavingOccasion = {
  ...possibleErrorsOnMutatingResource,
  ownDatesLimitReached: {
    message: "The workspace already has the most own dates it may keep",
    status: 409,
  },
} satisfies ErrorMap & Record<typeof OWN_DATES_LIMIT_CODE, unknown>

/** Making a plan, or another idea for one line: the AI studio's model calls plus the plan's own conflicts. */
export const possibleErrorsOnStudioPlan = {
  ...possibleErrorsOnStudioAi,
  ...planConflictErrors,
} satisfies ErrorMap

/** Changing a plan without a model call (skip a line, start the drafts). */
export const possibleErrorsOnChangingPlan = {
  ...possibleErrorsOnMutatingResource,
  ...aiNotConnectedError,
  ...planConflictErrors,
} satisfies ErrorMap

/** The AI studio's calls that need no model (times, review). */
export const possibleErrorsOnStudioReading = {
  businessError,
  ...destinationChoiceErrors,
} satisfies ErrorMap

/** A page profile edit is a compare-and-set: it can lose to a rebuild three times in a row. */
export const possibleErrorsOnUpdatingPageProfile = {
  ...possibleErrorsOnMutatingResource,
  pageProfileWriteConflict: {
    message: "The page profile changed while it was saved. Try again.",
    status: 409,
  },
} satisfies ErrorMap

/** Reading the page again is a paid model call, so it waits 10 minutes after the last read. */
export const possibleErrorsOnRebuildingPageProfile = {
  ...possibleErrorsOnMutatingResource,
  pageProfileRebuildTooSoon: {
    message: "The page was read a moment ago.",
    status: 429,
    data: fixDataSchema,
  },
} satisfies ErrorMap

/** Making a media job: `aiMediaJobService.create` answers these codes. */
export const possibleErrorsOnCreatingMedia = {
  notFound,
  businessError,
  ...workspaceBlockedError,
  ...possibleIdempotencyErrors,
  // The AI pictures a job will draw are counted against the Posts AI day limit when it is created.
  aiDailyLimitReached: postAiCallErrors.aiDailyLimitReached,
  mediaJobInProgress: {
    message: "A job of this kind is already running for this workspace",
    status: 409,
    data: fixDataSchema,
  },
  mediaKindUnavailable: {
    message: "This kind of media cannot be created on this server yet",
    status: 501,
    data: fixDataSchema,
  },
  aiVideoDailyLimit: {
    message: "This workspace reached its AI video limit for today",
    status: 429,
    data: fixDataSchema,
  },
  aiVideoDisabled: {
    message: "AI video is turned off on this server",
    status: 409,
    data: fixDataSchema,
  },
  aiVideoNotConnected: {
    message: "No AI video provider is connected to this workspace",
    status: 409,
    data: fixDataSchema,
  },
  videoOptionUnsupported: {
    message: "The connected video model does not make this length or frame",
    status: 422,
  },
} satisfies ErrorMap

/** The ElevenLabs voice list: the saved key was rejected (409) or the list could not be loaded (502). */
export const possibleErrorsOnListingElevenLabsVoices = {
  ...possibleErrorsOnFindingResource,
  elevenLabsKeyRejected: {
    message: "ElevenLabs rejected the API key",
    status: 409,
  },
  elevenLabsUnavailable: {
    message: "The ElevenLabs voice list could not be loaded",
    status: 502,
  },
} satisfies ErrorMap

/** Optimizing a library file again: a file whose failure is its own answers `mediaNotRetryable`. */
export const possibleErrorsOnRetryingMediaProcessing = {
  ...possibleErrorsOnMutatingResource,
  mediaNotRetryable: {
    message: "This file cannot be made usable; upload another one",
    status: 409,
  },
} satisfies ErrorMap

/** A snippet or set name is unique per workspace: the services answer `snippetNameTaken` / `targetSetNameTaken`. */
export const possibleErrorsOnCreatingPostSnippet = {
  ...possibleErrorsOnCreatingResource,
  ...workspaceBlockedError,
  snippetNameTaken: {
    message: "A snippet with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnMutatingPostSnippet = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  snippetNameTaken: {
    message: "A snippet with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

/** Only a `signature` can be the default: anything else answers 422. */
export const possibleErrorsOnSettingDefaultSignature = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
} satisfies ErrorMap

export const possibleErrorsOnCreatingPostTargetSet = {
  ...possibleErrorsOnCreatingResource,
  ...workspaceBlockedError,
  targetSetNameTaken: {
    message: "A set with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnMutatingPostTargetSet = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  targetSetNameTaken: {
    message: "A set with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

/**
 * RSS/Atom feed auto-posting: `socialPostFeedService` answers these codes. A
 * feed's address is unique per workspace, "run now" has a 5-minute cool-down
 * and a preview is limited to 10 per hour.
 */
const postFeedConflicts = {
  feedUrlTaken: {
    message: "This feed is already registered in the workspace",
    status: 409,
  },
  feedNotActive: {
    message: "The feed is not active",
    status: 409,
  },
  feedCheckCooldown: {
    message: "A feed can be checked by hand once every 5 minutes",
    status: 409,
  },
  feedCheckInProgress: {
    message: "A check of this feed is already waiting or running",
    status: 409,
  },
} satisfies ErrorMap

/**
 * An address is fetched and parsed before a feed is saved or previewed:
 * `feedNotParseable` (not an RSS/Atom feed; `data.suggestedUrl` names the feed
 * an HTML page advertises, when it does) and `feedUnreachable` (could not be
 * fetched). Nothing is stored in either case.
 */
const postFeedAddressErrors = {
  feedNotParseable: {
    message: "The address is not an RSS or Atom feed",
    status: 422,
    data: z.object({ suggestedUrl: z.string().optional() }).optional(),
  },
  feedUnreachable: {
    message: "The feed address could not be fetched",
    status: 422,
  },
  feedFetchUnavailable: {
    message: "Feed fetching is not available",
    status: 503,
  },
} satisfies ErrorMap

/** Saving an address fetches it; the workspace's hourly budget for outside fetches (`POST_FEED_FETCH_PER_HOUR`) can be spent. */
const postFeedFetchRateError = {
  feedFetchRateLimited: {
    message: "Too many feed address checks. Try again later",
    status: 429,
  },
} satisfies ErrorMap

/** A feed template that does not parse: `data` says where (`line`, `column`) and in which field. */
const postFeedTemplateErrors = {
  templateInvalid: {
    message: "The template is not valid",
    status: 422,
    data: z
      .object({
        code: z.string(),
        column: z.number(),
        field: z.string(),
        line: z.number(),
      })
      .optional(),
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingPostFeed = {
  ...possibleErrorsOnCreatingResource,
  ...workspaceBlockedError,
  ...postFeedAddressErrors,
  ...postFeedFetchRateError,
  ...postFeedTemplateErrors,
  feedUrlTaken: postFeedConflicts.feedUrlTaken,
} satisfies ErrorMap

export const possibleErrorsOnMutatingPostFeed = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  ...postFeedAddressErrors,
  ...postFeedFetchRateError,
  ...postFeedTemplateErrors,
  feedUrlTaken: postFeedConflicts.feedUrlTaken,
} satisfies ErrorMap

export const possibleErrorsOnChangingPostFeed = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  ...postFeedConflicts,
} satisfies ErrorMap

export const possibleErrorsOnReadingPostFeedItem = {
  ...possibleErrorsOnFindingResource,
  ...workspaceBlockedError,
  ...postFeedAddressErrors,
} satisfies ErrorMap

export const possibleErrorsOnTestingPostFeed = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  ...postFeedAddressErrors,
  feedHasNoItems: {
    message: "The feed has no items yet",
    status: 422,
  },
  feedTestRateLimited: {
    message: "Too many test posts. Try again later",
    status: 429,
  },
} satisfies ErrorMap

export const possibleErrorsOnPreviewingPostFeed = {
  businessError,
  ...possibleIdempotencyErrors,
  ...workspaceBlockedError,
  ...postFeedAddressErrors,
  feedPreviewRateLimited: {
    message: "Too many feed previews. Try again later",
    status: 429,
  },
} satisfies ErrorMap

/** Liking or deleting a comment the post's channel cannot do: `channelPostCommentsService` answers `commentActionUnsupported`. */
export const possibleErrorsOnChangingPostComment = {
  ...possibleErrorsOnMutatingResource,
  commentActionUnsupported: {
    message: "This channel does not support that action on comments",
    status: 409,
  },
} satisfies ErrorMap

/**
 * Starting a read-from-channel comment export: `channelPostCommentExportService`
 * answers `commentExportUnsupported` (a post's channel cannot be read) and
 * `exportInProgress` (the start lock is being taken); an owner without a message
 * left answers 429; an expired plan is refused first by the token gate (403
 * `trialExpired` / `macLimitReached`), then by the handler's own check (402).
 */
export const possibleErrorsOnStartingChannelPostCommentExport = {
  ...possibleErrorsOnMutatingResource,
  ...workspaceBlockedError,
  commentExportUnsupported: {
    message: "The comments of this channel cannot be read from the channel",
    status: 409,
  },
  exportInProgress: {
    message: "An export of these posts is starting. Try again in a moment",
    status: 409,
  },
  postMessageQuotaExceeded,
} satisfies ErrorMap

/** Calling the platform for a social account: `socialAccountOperations` answers these codes. */
export const possibleErrorsOnUsingSocialAccount = {
  ...possibleErrorsOnMutatingResource,
  providerNotSupported: {
    message: "This network cannot be used yet",
    status: 422,
  },
  providerUnavailable: {
    message: "The platform could not be reached",
    status: 502,
  },
  socialAccountDisconnected: {
    message: "The account is disconnected",
    status: 409,
  },
  socialAccountNeedsReauth: {
    message: "The platform rejected the account's token",
    status: 409,
  },
} satisfies ErrorMap

/** Composing a post: `socialPostService` and `assertWorkspaceNotBlocked` raise these. */
export const possibleErrorsOnChangingSocialPost = {
  ...possibleErrorsOnMutatingResource,
  // Publishing now (and retrying) refuses when the owner has no message left.
  postMessageQuotaExceeded,
  socialPostKeyConflict: {
    message: "This idempotency key was already used with a different post",
    status: 409,
  },
  socialPostChangedMeanwhile: {
    message: "The post changed since it was read",
    status: 409,
  },
  socialPostNotRemovable: {
    message: "The post has no published destination to remove",
    status: 409,
  },
  socialPostNotDeletable: {
    message: "Only a draft can be deleted",
    status: 409,
  },
  socialPostNotPublishable: {
    message: "Only a draft or scheduled post can be published",
    status: 409,
  },
  socialPostContentInvalid: {
    message: "A destination cannot publish the post as composed",
    status: 422,
  },
  socialPostTargetNotRetryable: {
    message: "Only a failed target, or one waiting for review, can be retried",
    status: 409,
  },
  socialPostTargetNotReviewable: {
    message: "Only a target waiting for review can be resolved",
    status: 409,
  },
  socialPostNotEditable: {
    message: "Only a draft or scheduled post can be edited",
    status: 409,
  },
  socialPostNotSchedulable: {
    message: "Only a draft or scheduled post can be scheduled",
    status: 409,
  },
  socialPostTargetNotReschedulable: {
    message:
      "A destination is publishing, was already tried, or is due within a minute, so the post cannot be moved",
    status: 409,
  },
  socialPostPartNotResumable: {
    message:
      "Only the first part that is not published can be retried or resolved",
    status: 409,
  },
  socialPostHeadUnconfirmed: {
    message:
      "The first post is not confirmed, so its follow-up parts cannot be published after it",
    status: 409,
  },
  duplicateFailed: {
    message: "The post could not be duplicated",
    status: 409,
  },
  socialPostNotRecurrable: {
    message: "Only a draft that is not itself a repeated copy can repeat",
    status: 409,
  },
  socialPostRecurrenceEnded: {
    message: "The series has ended; set a rule again to start a new one",
    status: 409,
  },
  socialPostOccurrenceSettled: {
    message: "A run that already happened cannot be skipped or restored",
    status: 409,
  },
  socialPostIsRecurringTemplate: {
    message:
      "A repeating post is a template: end its series before publishing or scheduling it",
    status: 409,
  },
  approvalRequired: {
    message:
      "This post waits for approval: approve it with the approve action before scheduling or publishing it",
    status: 409,
    data: fixDataSchema,
  },
  needsHumanApproval: {
    message:
      "This post waits for a person to approve it in the Posts page, or a person already approved it: only a member can schedule, publish, copy or change it now",
    status: 403,
  },
  ...workspaceBlockedError,
} satisfies ErrorMap

/** `socialPosts.updateAiStudio`: only a draft keeps the AI screens' state. */
export const possibleErrorsOnChangingSocialPostAiStudio = {
  ...possibleErrorsOnMutatingResource,
  socialPostNotDraft: {
    message: "Only a draft keeps AI studio state",
    status: 409,
  },
} satisfies ErrorMap

/**
 * Making or changing an AI series: a missing AI to write with, destinations
 * the caller must name differently, the cap on live series, an ended series.
 */
export const possibleErrorsOnChangingAiSeries = {
  ...possibleErrorsOnChangingSocialPost,
  ...aiNotConnectedError,
  ...destinationChoiceErrors,
  aiSeriesLimitReached: {
    message: "The workspace already has the most AI series it may keep",
    status: 409,
    data: fixDataSchema,
  },
  aiSeriesEnded: {
    message: "The series has ended and cannot be changed",
    status: 409,
  },
} satisfies ErrorMap &
  Record<
    typeof AI_SERIES_ENDED_CODE | typeof AI_SERIES_LIMIT_REACHED_CODE,
    unknown
  >

export const possibleErrorsOnSchedulingAccountDeletion = {
  ...possibleErrorsOnMutatingResource,
} satisfies ErrorMap

/** What an AI file call that embeds (create, reindex, search) can refuse with. */
const aiFileEmbeddingErrors = {
  noEmbeddingProvider: {
    message:
      "No embedding provider: connect OpenAI or Gemini, or turn on AI Platform with an OpenAI or Gemini provider",
    status: 400,
  },
  aiPlatformCreditsExhausted: {
    message:
      "AI Platform would embed and the workspace owner has run out of AI credits",
    status: 402,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingAIFile = {
  ...possibleErrorsOnCreatingResource,
  ...aiFileEmbeddingErrors,
} satisfies ErrorMap

/** Reindex with parameters while a processing run is already active. */
export const possibleErrorsOnReindexingResource = {
  ...possibleErrorsOnMutatingResource,
  ...aiFileEmbeddingErrors,
  conflict: {
    message:
      "File is being processed; parameters were not applied. Retry when processingRun finishes.",
    status: 409,
  },
} satisfies ErrorMap

const decisionValidationErrors = {
  invalidDecisionContract: {
    message: "The AI Router decision contract is invalid",
    status: 400,
  },
  invalidDecisionEndpoint: {
    message: "The AI Router provider endpoint is invalid",
    status: 400,
  },
  invalidDecisionModel: {
    message: "The AI Router model configuration is invalid",
    status: 400,
  },
  invalidDecisionReference: {
    message: "An AI Router configuration reference is unavailable or invalid",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingDecisionConnection = {
  ...decisionValidationErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingDecisionConnection = {
  notFound,
  ...decisionValidationErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnTestingDecisionConnection = {
  notFound,
  invalidDecisionModel: decisionValidationErrors.invalidDecisionModel,
  decisionConnectionTestThrottled: {
    message:
      "An AI Router connection test is already running or was run recently",
    status: 429,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnCreatingDecisionProfile = {
  ...decisionValidationErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingDecisionProfile = {
  notFound,
  ...decisionValidationErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * A manual send refused up front because the channel's messaging window is
 * closed (`messagingWindowClosedException` in `@chatbotx.io/business`). On
 * WhatsApp, send a template with `messages.sendWhatsappTemplate` instead.
 */
export const possibleErrorsOnClosedMessagingWindow = {
  messagingWindowClosed: {
    message: "The messaging window is closed for this conversation",
    status: 409,
  },
} satisfies ErrorMap

/** Sending a message that may carry products (`contacts.sendMessage`). */
export const possibleErrorsOnSendingMessage = {
  ...possibleErrorsOnMutatingResource,
  [PRODUCT_MESSAGE_UNRESOLVABLE_CODE]: productMessageUnresolvable,
  [CHANNEL_POST_SHARE_REFUSED_CODE]: channelPostShareRefused,
  [IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE]: imagesNotSupportedOnChannel,
  [ATTACHMENT_UPLOAD_INVALID_CODE]: attachmentUploadInvalid,
  ...possibleErrorsOnClosedMessagingWindow,
  VOICE_SEND_NOT_SUPPORTED: voiceSendNotSupported,
  SMS_OPT_IN_REQUIRED: smsOptInRequired,
  SMS_ATTACHMENTS_NOT_SUPPORTED: smsAttachmentsNotSupported,
} satisfies ErrorMap

/** WhatsApp calling settings/hours: Meta or the local mirror failing is a 502. */
export const possibleErrorsOnUpdatingWhatsappCalling = {
  notFound,
  businessError,
  whatsappCallingUpstream: {
    message: "Meta did not apply the calling change. Try again.",
    status: 502,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Import upload: an unsupported or oversized file is a 400 the caller can fix. */
export const possibleErrorsOnCreatingImportUpload = {
  businessError,
  importUnsupportedFileType: {
    message: "Unsupported file type for this import. Use a CSV or XLSX file.",
    status: 400,
  },
  importFileTooLarge: {
    message: "The file exceeds the size limit for this import.",
    status: 400,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Reading an uploaded import file's headers: all four failures are 400s. */
export const possibleErrorsOnPeekingImportHeaders = {
  notFound,
  businessError,
  importUnableToReadHeaders: {
    message: "The file's headers could not be read.",
    status: 400,
  },
  importUnsupportedFileType: {
    message: "Unsupported file type for this import. Use a CSV or XLSX file.",
    status: 400,
  },
  importFileTooLarge: {
    message: "The file exceeds the size limit for this import.",
    status: 400,
  },
  importTooManyRows: {
    message: "The file has more rows than this import allows.",
    status: 400,
  },
} satisfies ErrorMap

/** Resending a failed message: only a failed, undelivered DM can be resent (409). */
export const possibleErrorsOnResendingMessage = {
  notFound,
  businessError,
  messageNotResendable: {
    message:
      "The message cannot be resent: it did not fail, was already delivered, was not sent by a person or the API, is a public comment reply, or is already being resent.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Starting a contact import: only one import may run per workspace (409). */
export const possibleErrorsOnStartingContactImport = {
  notFound,
  businessError,
  contactImportAlreadyRunning: {
    message: "A contact import is already running for this workspace.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * A read that uses POST because its filter body does not fit a query string.
 * It is exempt from idempotency (`IDEMPOTENCY_EXEMPT_PATHS`), so it does
 * not declare the idempotency codes.
 */
export const possibleErrorsOnReadingWithBody = {
  notFound,
  businessError,
} satisfies ErrorMap

/** A body-filtered read that counts (`broadcasts.previewAudience`). */
export const possibleErrorsOnCountingWithBody = {
  ...possibleErrorsOnReadingWithBody,
  countTimeout,
} satisfies ErrorMap

/** Starting a product import: one import per workspace (409), file checks (404/422). */
export const possibleErrorsOnStartingProductImport = {
  ...externalStoreManagedErrors,
  notFound,
  businessError,
  // Reading the file's headers when `columnMap` is omitted.
  importUnableToReadHeaders:
    possibleErrorsOnPeekingImportHeaders.importUnableToReadHeaders,
  importUnsupportedFileType:
    possibleErrorsOnPeekingImportHeaders.importUnsupportedFileType,
  importFileTooLarge: possibleErrorsOnPeekingImportHeaders.importFileTooLarge,
  importTooManyRows: possibleErrorsOnPeekingImportHeaders.importTooManyRows,
  productImportFileNotFound: {
    message: "The uploaded product import file was not found.",
    status: 404,
  },
  productImportFileTypeInvalid: {
    message: "The file is not a valid product import file.",
    status: 422,
  },
  productImportFormatMismatch: {
    message: "`format` does not match the uploaded file.",
    status: 422,
  },
  productImportAlreadyRunning: {
    message: "A product import is already running for this workspace.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Generating a call summary: no transcript / provider not connected (422), concurrent run (409). */
export const possibleErrorsOnGeneratingCallSummary = {
  aiPlatformCreditsExhausted: { message: "No AI credits left.", status: 402 },
  notFound,
  businessError,
  callTranscriptEmpty: {
    message: "This call has no transcript to summarize.",
    status: 422,
  },
  callSummaryProviderNotConnected: {
    message: "The chosen AI provider is not connected to this workspace.",
    status: 422,
  },
  callSummaryProviderRequired: {
    message: "Choose an AI provider explicitly: pass `provider`.",
    status: 422,
  },
  summaryAlreadyGenerating: {
    message: "A summary is already being generated for this call.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Inbox translation: every way a translation can be refused or fail, each with
 * its own code so an agent can branch on it (`translation<Name>`). Declared on
 * the operations that surface them (settings, test, preview). A send with
 * `translate: true` throws {@link possibleErrorsOnTranslatedSend} instead.
 */
export const possibleErrorsOnTranslating = {
  notFound,
  businessError,
  ...Object.fromEntries(
    Object.values(TRANSLATION_API_ERRORS).map(
      ({ code, status, message }) => [code, { message, status }] as const,
    ),
  ),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * A send with `translate: true` whose text could not be translated: nothing was
 * sent, and `data` says why and whether translation was turned off.
 */
export const possibleErrorsOnTranslatedSend = {
  translationNotSent: TRANSLATION_NOT_SENT_ERROR,
} satisfies ErrorMap

/** AI hand-over apply-to-all: every refusal is a 422 with its own code. */
const aiHandoverRefusal = (message: string) => ({ message, status: 422 })

export const possibleErrorsOnApplyingAiHandover = {
  notFound,
  businessError,
  aiHandoverBulkConfirmCountExceeded: aiHandoverRefusal(
    "More threads are eligible than `confirmCount` allows: run a dry run again and confirm the new count.",
  ),
  aiHandoverBulkRunNotStartable: aiHandoverRefusal(
    "A previous run is still stopping on this Page: try again shortly.",
  ),
  aiHandoverBulkPageNotConnected: aiHandoverRefusal(
    "The Page is not connected.",
  ),
  aiHandoverBulkAutomationNotActive: aiHandoverRefusal(
    "Business AI automation must be enabled and running.",
  ),
  aiHandoverBulkNothingToRetry: aiHandoverRefusal(
    "There is no failed run to retry.",
  ),
  aiHandoverBulkMessageRequired: aiHandoverRefusal(
    "Turning it off needs the message sent to the customers it takes back.",
  ),
  aiHandoverBulkMessageTooLong: aiHandoverRefusal("The message is too long."),
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Conversation routing (thread control) refusals from the channel. */
export const possibleErrorsOnThreadControl = {
  ...possibleErrorsOnMutatingResource,
  threadControlUnsupported: {
    message: "This channel does not support that thread-control action.",
    status: 400,
  },
  threadControlFailed: {
    message: "The channel refused the thread-control change.",
    status: 400,
  },
} satisfies ErrorMap

/** Coexist toggle: invalid channel credentials (409) or Meta refusing the sync (502). */
export const possibleErrorsOnSettingCoexist = {
  ...possibleErrorsOnMutatingResource,
  coexistInvalidAuth: {
    message: "The channel's credentials are invalid: reconnect the channel.",
    status: 409,
  },
  coexistContactImportRunning: {
    message:
      "This page's contacts are still importing and its history sync follows by itself: wait for it.",
    status: 409,
  },
  coexistSyncNotStarted: {
    message: "Coexist is on, but Meta did not start the sync. Try again.",
    status: 502,
  },
} satisfies ErrorMap

/** Zalo personal old message sync: a contact import still holds the inbox (409). */
export const possibleErrorsOnSettingZaloPersonalHistorySync = {
  ...possibleErrorsOnMutatingResource,
  coexistContactImportRunning: {
    message:
      "This account's contacts are still importing and its old message sync follows by itself: wait for it.",
    status: 409,
  },
  zaloPersonalProxyRequired: {
    message:
      "Old message sync needs the channel to use a proxy in Vietnam. Set one with zaloPersonal.setProxy first.",
    status: 409,
  },
} satisfies ErrorMap

/** Conversions API test event: Meta or the channel refused it (422). */
export const possibleErrorsOnSettingCapiDataset = {
  ...possibleErrorsOnMutatingResource,
  capiRequestFailed: {
    message: "Meta rejected the Conversions API request.",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnSendingCapiTestEvent = {
  ...possibleErrorsOnSettingCapiDataset,
  capiTestEventRefused: {
    message: "The test event could not be sent.",
    status: 422,
  },
} satisfies ErrorMap

/**
 * Sending one Meta Conversions API signal by hand (`metaCapiEvents.create`).
 * The codes and statuses mirror `metaCapiManualErrors` in
 * `@chatbotx.io/business`, which throws them; a test pins the two together.
 * The body-level idempotency conflict has its own code because
 * `idempotencyKeyReused` already means a reused `Idempotency-Key` header.
 */
export const possibleErrorsOnSendingMetaCapiEvent = {
  ...possibleErrorsOnCreatingResource,
  notFound,
  // The customer's latest conversation can be a review thread.
  reviewUnavailable,
  reviewInboxMismatch,
  metaCapiSignalNotManual: {
    message: "This event cannot be sent manually",
    status: 422,
  },
  metaCapiChannelUnsupported: {
    message: "This channel does not support Meta Conversions API events",
    status: 422,
  },
  metaCapiNotConnected: {
    message: "Meta Conversions API is not connected for this channel",
    status: 409,
  },
  metaCapiReconnectRequired: {
    message: "Meta Conversions API must be reconnected for this channel",
    status: 409,
  },
  metaCapiClickIdMissing: {
    message:
      "WhatsApp events need a click-to-WhatsApp ad click id, which this contact does not have",
    status: 409,
  },
  metaCapiValueInvalid: {
    message: "A positive value such as 19.99 is required",
    status: 422,
  },
  metaCapiCurrencyInvalid: {
    message: "Currency must be a valid 3-letter ISO 4217 code such as USD",
    status: 422,
  },
  metaCapiOrderIdInvalid: {
    message: "The order id must be 1 to 200 characters",
    status: 422,
  },
  metaCapiIdentifierRequired: {
    message: "An email or a phone number is required",
    status: 422,
  },
  metaCapiEmailInvalid: {
    message: "The email address is not valid",
    status: 422,
  },
  metaCapiPhoneInvalid: {
    message: "The phone number is not valid for the workspace country",
    status: 422,
  },
  metaCapiEventIdempotencyKeyConflict: {
    message: "This idempotency key was already used for a different event",
    status: 409,
  },
  // `orderNumber` fills the event from an order of the workspace.
  ...declareBusinessErrors(metaConversionsErrors, [
    "orderNotFound",
    "orderFieldsConflict",
    "dryRunNotIdempotent",
    "testNotIdempotent",
    // `oncePerOrder` refused a second send of the order's event.
    "orderEventAlreadySent",
    // `occurredAt` (or the order's own time) outside the chat window.
    "eventTooOld",
    "eventInFuture",
    // `testEventCode`: a code Events Manager does not show, or Meta refusing the test.
    "testEventCodeInvalid",
    "testEventFailed",
    // A test the customer's conversation cannot carry, or a destination that cannot send.
    "contactNoConversation",
    "contactNotFound",
    "destinationNotConnected",
  ]),
} satisfies ErrorMap

/** Syncing WhatsApp routing roles: Meta's lookup can fail (502). */
export const possibleErrorsOnSyncingRoutingRoles = {
  ...possibleErrorsOnMutatingResource,
  routingRolesUnavailable: {
    message: "Meta did not return the routing roles. Try again.",
    status: 502,
  },
} satisfies ErrorMap

/** Cursor-paged list: a cursor that does not decode is a 400. */
export const possibleErrorsOnListingWithCursor = {
  ...possibleErrorsOnListingResource,
  invalidCursor: {
    message: "The cursor is invalid. Start again without a cursor.",
    status: 400,
  },
} satisfies ErrorMap

/**
 * Ads funnel, daily funnel and delivery summary: a range that starts more than
 * 13 months ago is a 400 (the conversion history keeps 13 months).
 */
export const possibleErrorsOnAdsRange = {
  ...possibleErrorsOnListingResource,
  ...declareBusinessErrors(conversionsErrors, ["rangeTooOld"]),
} satisfies ErrorMap

/** The ad performance and daily reports: the range rule, and an `inboxIds` selection that is not valid (400). */
export const possibleErrorsOnAdsReport = {
  ...possibleErrorsOnAdsRange,
  ...declareBusinessErrors(conversionsErrors, ["invalidInboxIds"]),
} satisfies ErrorMap

/** The ad conversations report counts conversations (no history limit), so it has no `rangeTooOld`; only a bad `inboxIds` selection is a 400. */
export const possibleErrorsOnAdsConversationsReport = {
  ...possibleErrorsOnListingResource,
  ...declareBusinessErrors(conversionsErrors, ["invalidInboxIds"]),
} satisfies ErrorMap

/** The Ads conversion export: the same range rule, and a cursor that no longer resolves. */
export const possibleErrorsOnAdsExport = {
  ...possibleErrorsOnListingWithCursor,
  ...possibleErrorsOnAdsRange,
} satisfies ErrorMap

/** Cursor-paged children of one resource: the parent can also be absent. */
export const possibleErrorsOnFindingWithCursor = {
  ...possibleErrorsOnFindingResource,
  invalidCursor: {
    message: "The cursor is invalid. Start again without a cursor.",
    status: 400,
  },
} satisfies ErrorMap

/** Meta Catalog select/sync: a second run while one is active is a 409. */
/** The stored Meta Catalog credential is missing or no longer valid. */
const metaCatalogReconnectRequired = {
  message:
    "The Meta Catalog connection needs to be reconnected in the builder.",
  status: 400,
}

export const possibleErrorsOnStartingMetaCatalogRun = {
  notFound,
  businessError,
  metaCatalogSyncAlreadyRunning: {
    message: "A catalog sync or import is already running for this workspace.",
    status: 409,
  },
  metaCatalogReconnectRequired,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Creating a Meta catalog: needs a connected Meta Catalog (404 otherwise). */
export const possibleErrorsOnCreatingMetaCatalog = {
  notFound,
  businessError,
  metaCatalogReconnectRequired,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Ad creative image upload: the type and size checks are 400s. */
export const possibleErrorsOnCreatingAdImageUpload = {
  notFound,
  businessError,
  adsCreativeUnsupportedImage: {
    message:
      "Use a JPEG, PNG, GIF or WebP image whose extension matches its type",
    status: 400,
  },
  adsCreativeImageTooLarge: {
    message: "Ad images are limited to 10 MB",
    status: 400,
  },
  messagingAdsReconnectRequired: {
    message:
      "The messaging-ads connection for this integration is missing or invalid: reconnect it in the builder.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnActivatingBroadcast = {
  notFound,
  businessError,
  broadcastPlanLimit,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnDeletingResource = {
  notFound,
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Meta Catalog disconnect: refused while a sync or import is running. */
export const possibleErrorsOnDisconnectingMetaCatalog = {
  ...possibleErrorsOnDeletingResource,
  metaCatalogSyncAlreadyRunning:
    possibleErrorsOnStartingMetaCatalogRun.metaCatalogSyncAlreadyRunning,
} satisfies ErrorMap

/**
 * Booking/cancel/delete on appointments can throw five `ChatbotXException`
 * codes at status 409 that no other route set covers — `slotUnavailable`,
 * `appointmentAvailabilityChanged`, `appointmentAlreadyScheduled` (booking),
 * `appointmentNotCancellable` (cancel), `appointmentDeleteBlocked` (delete).
 * oRPC matches a thrown error to its declaration by code *and* exact status;
 * on a miss it silently degrades to `defined: false` — the error still
 * reaches the caller but never appears in the spec — so these must be
 * declared explicitly rather than folded into `businessError`.
 */
const slotUnavailable = {
  message: "Appointment slot is unavailable",
  status: 409,
}

const appointmentAvailabilityChanged = {
  message: "Appointment calendar availability changed. Please try again.",
  status: 409,
}

const appointmentAlreadyScheduled = {
  message: "Contact already has a scheduled appointment for this calendar",
  status: 409,
}

const appointmentNotCancellable = {
  message: "Appointment cannot be cancelled",
  status: 409,
}

const appointmentDeleteBlocked = {
  message: "Cancel upcoming appointments before deleting them",
  status: 409,
}

const invalidAppointmentConversation = {
  message: "Appointment conversation does not belong to the contact",
  status: 400,
}

const appointmentCalendarInactive = {
  message: "Appointment calendar is inactive",
  status: 409,
}

export const possibleErrorsOnBookingAppointment = {
  notFound,
  businessError,
  // `inboxId` on a review conversation (`resolveContactInboxForConversation`).
  reviewUnavailable,
  reviewInboxMismatch,
  invalidAppointmentConversation,
  slotUnavailable,
  appointmentAvailabilityChanged,
  appointmentAlreadyScheduled,
  appointmentNotCancellable,
  appointmentDeleteBlocked,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * `appointments.createBookingLink`: an inactive calendar is a 409
 * `appointmentCalendarInactive`; with `send=true` the message send can also
 * fail like `messages.create` (`validation` 422 is in `commonApiErrors`).
 */
export const possibleErrorsOnCreatingBookingLink = {
  notFound,
  reviewUnavailable,
  reviewInboxMismatch,
  appointmentCalendarInactive,
  ...possibleErrorsOnCreatingResource,
  // `send=true` into a voice conversation (a call carries no typed messages).
  VOICE_SEND_NOT_SUPPORTED: voiceSendNotSupported,
  SMS_OPT_IN_REQUIRED: smsOptInRequired,
} satisfies ErrorMap

/**
 * Disconnecting an external (Google/Outlook) calendar connection that is
 * still referenced by an appointment calendar throws `connectionInUse` (409)
 * — see `getDisconnectableGoogleConnection` in
 * `packages/business/src/appointment-external-calendar/service.ts`.
 */
const connectionInUse = {
  message: "Connection is in use",
  status: 409,
}

export const possibleErrorsOnDisconnectingExternalCalendar = {
  notFound,
  businessError,
  connectionInUse,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Appointment calendar create/update/rename/duplicate can throw two more
 * `ChatbotXException` codes at 409 — `nameAlreadyExists`
 * (`throwMappedUniqueError` in
 * `packages/business/src/appointment-calendar/service.ts`) and
 * `duplicateReminder` (same file, `update`, on a duplicate reminder
 * flow+timing). Same declare-or-vanish rule as
 * `possibleErrorsOnBookingAppointment` above.
 */
const nameAlreadyExists = {
  message: "Calendar name already exists",
  status: 409,
}

const duplicateReminder = {
  message: "Duplicate reminder: same flow and timing already exists",
  status: 409,
}

export const possibleErrorsOnCreatingAppointmentCalendar = {
  businessError,
  nameAlreadyExists,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingAppointmentCalendar = {
  notFound,
  businessError,
  nameAlreadyExists,
  duplicateReminder,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * `ContactScanService.schedule` (packages/business/src/contact-scan/service.ts) throws six
 * distinct `ChatbotXException` codes, two of them 409 — same declare-or-vanish rule as
 * `possibleErrorsOnBookingAppointment` above.
 */
export const possibleErrorsOnSchedulingContactScan = {
  businessError,
  contactScanFromTimeInvalid: {
    message: "Scan-from time must be in the past",
    status: 400,
  },
  contactScanInboxNotFound: { message: "Inbox not found", status: 404 },
  contactScanChannelUnsupported: {
    message: "This channel does not support Automatic Customer Scan",
    status: 400,
  },
  contactScanIntegrationDisconnected: {
    message: "This inbox is not connected",
    status: 400,
  },
  contactScanCooldown: {
    message:
      "This inbox was scanned recently. Please wait before scanning again.",
    status: 409,
  },
  contactScanAlreadyRunning: {
    message: "A scan is already running for this inbox.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Contact sync (`contactSyncs.*`): codes from `CONTACT_SYNC_ERROR_CODES`. */
const contactSyncSourceErrors = {
  contactSyncNotConfigured: {
    message: "The AhaChat sync is not configured on this server",
    status: 503,
  },
  contactSyncSourceUnavailable: {
    message: "AhaChat could not be reached: retry shortly",
    status: 503,
  },
  contactSyncSourceNotFound: { message: "Source not found", status: 404 },
  contactSyncSourceNotEligible: {
    message: "This source cannot be synced",
    status: 422,
  },
} as const

export const possibleErrorsOnReadingContactSyncSource = {
  businessError,
  ...contactSyncSourceErrors,
} satisfies ErrorMap

export const possibleErrorsOnContactSyncSource = {
  businessError,
  ...contactSyncSourceErrors,
  contactSyncMappingInvalid: {
    message: "Some mappings are invalid",
    status: 422,
    data: contactSyncMappingInvalidDataSchema,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnSchedulingContactSync = {
  businessError,
  ...contactSyncSourceErrors,
  contactSyncAlreadyRunning: {
    message: "A contact sync is already running in this workspace",
    status: 409,
    data: contactSyncAlreadyRunningDataSchema,
  },
  contactSyncCooldown: {
    message: "Contacts can be synced once every 4 hours",
    status: 409,
    data: contactSyncCooldownDataSchema,
  },
  contactSyncNoSources: { message: "Choose at least one source", status: 422 },
  contactSyncTooManySources: {
    message: "Too many sources in one sync",
    status: 422,
  },
  contactSyncDuplicateSource: {
    message: "A source is listed twice",
    status: 422,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Retrying an import's history sync: a write, so it takes an idempotency key. */
export const possibleErrorsOnRetryingContactSyncHistory = {
  businessError,
  contactSyncSourceNotFound: { message: "Source not found", status: 404 },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Starting the contacts-first import at page connect: every page the service
 * cannot import falls back with a reason instead of an error, so only a
 * missing configuration refuses the call.
 */
export const possibleErrorsOnConnectingContactSyncImport = {
  businessError,
  contactSyncNotConfigured: {
    message: "The AhaChat sync is not configured on this server",
    status: 503,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** The session procedures' refusal of a member who is not a workspace admin. */
export const contactSyncNotAdminError = {
  contactSyncNotAdmin: {
    message: "Only a workspace admin can sync contacts from AhaChat",
    status: 403,
  },
} as const

/** Session procedures of the sync dialog: a workspace admin only. */
export const possibleErrorsOnContactSyncAdmin = {
  businessError,
  ...contactSyncSourceErrors,
  ...contactSyncNotAdminError,
  contactSyncRunNotFound: { message: "Contact sync not found", status: 404 },
} satisfies ErrorMap

export const possibleErrorsOnReadingContactSyncRun = {
  businessError,
  contactSyncRunNotFound: { message: "Contact sync not found", status: 404 },
} satisfies ErrorMap

export const possibleErrorsOnContactSyncRun = {
  businessError,
  contactSyncRunNotFound: { message: "Contact sync not found", status: 404 },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Minigame create/update enforce `Minigame_workspaceId_name_key`, surfaced by
 * `minigameService.rethrowNameConflict` as `nameAlreadyExists`/409. Same
 * declare-or-vanish rule as the appointment-calendar pair above.
 */
const minigameNameAlreadyExists = {
  message: "Minigame name already exists",
  status: 409,
}

export const possibleErrorsOnCreatingMinigame = {
  businessError,
  nameAlreadyExists: minigameNameAlreadyExists,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingMinigame = {
  notFound,
  businessError,
  nameAlreadyExists: minigameNameAlreadyExists,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Leaderboard status machine and score edits (`@chatbotx.io/business/leaderboard`)
 * reject out-of-state operations with these codes. Same declare-or-vanish
 * rule as the minigame pair above.
 */
const leaderboardStateErrors = {
  leaderboardActionNotAllowed: {
    message: "This action is not allowed in the leaderboard's current status",
    status: 409,
  },
  leaderboardFinished: {
    message: "Scores are locked because the leaderboard has finished",
    status: 409,
  },
  leaderboardNotPublished: {
    message: "Publish the leaderboard before editing scores",
    status: 409,
  },
  leaderboardParticipantBanned: {
    message: "This participant is banned",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnMutatingLeaderboard = {
  notFound,
  businessError,
  ...leaderboardStateErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnTriggeringLeaderboardRewards = {
  ...possibleErrorsOnMutatingLeaderboard,
  leaderboardNotFinished: {
    message: "Rewards can only be sent after the leaderboard finishes",
    status: 409,
  },
  leaderboardRewardFlowMissing: {
    message: "Choose a reward flow first",
    status: 422,
  },
  leaderboardRewardsAlreadySent: {
    message: "Rewards were already sent",
    status: 409,
  },
} satisfies ErrorMap

/**
 * Email topic create/update reject a duplicate name with `nameTaken` at 400
 * (`packages/business/src/email-topic/service.ts`), and create surfaces a
 * 404 when `folderId` names a folder that does not exist in the workspace
 * (`folderService.ensureExists`). Same declare-or-vanish rule as
 * `possibleErrorsOnBookingAppointment` above.
 */
const nameTaken = {
  message: "Name is already taken",
  status: 400,
}

export const possibleErrorsOnCreatingEmailTopic = {
  notFound,
  businessError,
  nameTaken,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingEmailTopic = {
  notFound,
  businessError,
  nameTaken,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * `refresh`/`verify` on a `Connection` whose status is not `connected`/
 * `degraded` throws `connectionInactive` (409) — see `ConnectionService` in
 * `@chatbotx.io/connections`.
 */
const connectionInactive = {
  message: "This connection is not active",
  status: 409,
}

/** `refresh`/`verify`/connect called against a provider with no `ConnectionAdapter`/store binding — an expected unsupported operation (e.g. a built-in connection with no satellite store), not a server failure. See `connectionNotConfiguredException` in `@chatbotx.io/business/errors`. */
const connectionNotConfigured = {
  message: "This connection provider is not configured",
  status: 400,
}

/** The provider's connect lifecycle is owned by a dedicated, permission-gated entry point (see `connectionProviderDedicatedOnlyException`). */
const connectionProviderDedicatedOnly = {
  message: "This provider can only be managed from its dedicated settings page",
  status: 403,
}

/** The provider has no `refreshAuth` handler (e.g. a static API-key credential). */
const connectionNotRefreshable = {
  message: "This connection provider does not support refresh",
  status: 400,
}

/** The connection holds a pasted token (a Meta System User page token): refresh and OAuth reconnect refuse it; paste a new token instead — see `connectionManualTokenUpdateRequiredException`. */
const connectionManualTokenUpdateRequired = {
  message:
    "This connection uses a pasted token that cannot be refreshed or reconnected with a login",
  status: 409,
}

export const possibleErrorsOnDisconnectingConnection = {
  connectionProviderDedicatedOnly,
  notFound,
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnRefreshingConnection = {
  connectionProviderDedicatedOnly,
  notFound,
  connectionInactive,
  connectionNotConfigured,
  connectionNotRefreshable,
  connectionManualTokenUpdateRequired,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnVerifyingConnection = {
  notFound,
  businessError,
  connectionInactive,
  connectionNotConfigured,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `connectFromCredentials`'s config-validation/live-check failures — see `ConnectionService` in `@chatbotx.io/connections`. */
const connectionWrongStrategy = {
  message: "This connection provider does not accept direct credentials",
  status: 400,
}

const connectionCredentialsRejected = {
  message: "The provided credentials were rejected",
  status: 400,
}

const connectionNotOAuth = {
  message: "This connection provider does not support an OAuth connect flow",
  status: 400,
}

/** `connections.create` for Instagram asked for a `config.loginType` the platform credential does not offer. */
const instagramLoginUnavailable = {
  message: "This Instagram login is not configured",
  status: 400,
}

/** The provider's OAuth code exchange or live credential-check failed with a transient upstream/transport error — see `connectionProviderUnavailableException` in `@chatbotx.io/business/errors`, thrown by `packages/connections`'s `credentials.ts` and `connect-session-flow.ts`. The exception itself carries either 502 or 503; this map documents the common 502 case. */
const connectionProviderUnavailable = {
  message: "The provider is temporarily unavailable. Please try again.",
  status: 502,
}

/** The tenant's channel-visibility policy hides this channel from an unattended API caller — see `channelHiddenException`. */
const channelHidden = {
  message: "This channel is not available for this workspace",
  status: 403,
}

export const possibleErrorsOnCreatingConnection = {
  connectionProviderDedicatedOnly,
  businessError,
  notFound,
  channelLimitReached: {
    message: "Channel limit reached for this plan",
    status: 400,
  },
  connectionAlreadyConnected: {
    message: "This provider is already connected in this workspace",
    status: 409,
  },
  connectionWrongStrategy,
  connectionCredentialsRejected,
  connectionNotOAuth,
  connectionNotConfigured,
  instagramLoginUnavailable,
  connectionProviderUnavailable,
  channelHidden,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** The pasted System User token cannot be used; each is fixed by another token or permission set, except a misconfigured platform app (contact support). */
const metaSystemUserTokenErrors = {
  metaTokenForAnotherApp: {
    message:
      "This token belongs to a different Meta app than the one available for this account or Page.",
    status: 400,
    data: z
      .object({ appId: z.string(), appName: z.string().optional() })
      .optional(),
  },
  metaTokenInvalid: {
    message: "Meta rejected this token: it is invalid or expired.",
    status: 400,
    data: z
      .object({
        metaCode: z.number().optional(),
        metaSubcode: z.number().optional(),
      })
      .optional(),
  },
  metaTokenNotSystemUser: {
    message: "This is not a System User token.",
    status: 400,
  },
  metaTokenMissingScopes: {
    message: "The token is missing required permissions.",
    status: 400,
    data: z.object({ missingScopes: z.string() }).optional(),
  },
  metaAppCredentialsInvalid: {
    message:
      "The Meta app this workspace uses is misconfigured. Contact support.",
    status: 400,
    data: z.object({ appId: z.string() }).optional(),
  },
  connectionProviderUnavailable,
} satisfies ErrorMap

/** `messengerChannels.connectWithSystemUserToken`: the token checks, the channel gates and the session cap. */
export const possibleErrorsOnConnectingWithSystemUserToken = {
  businessError,
  notFound,
  channelHidden,
  ...metaSystemUserTokenErrors,
  /** The token's app was added as the owner's own app while another one is held by connected Pages. */
  metaOwnAppInUse: {
    message: "This Meta app is used by connected Pages. Disconnect them first.",
    status: 409,
    data: z.object({ connectedPageCount: z.number() }).optional(),
  },
  connectSessionLimitReached: {
    message:
      "Too many pending connect sessions for this workspace. Complete or cancel an existing one first.",
    status: 429,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `messengerChannels.updateSystemUserToken`: the token checks plus the Page's own System User and app. */
export const possibleErrorsOnUpdatingSystemUserToken = {
  businessError,
  notFound,
  ...metaSystemUserTokenErrors,
  messengerSystemUserMismatch: {
    message: "This Page was connected with a different System User.",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `POST /v1/workspaces`: the owner's workspace quota, trial or MAC gate refused the create. */
export const possibleErrorsOnCreatingWorkspace = {
  businessError,
  workspaceLimitReached: {
    message: "Workspace limit reached for this plan",
    status: 400,
  },
  trialExpired: { message: "Trial expired", status: 403 },
  macLimitReached: {
    message: "Monthly active contact limit reached",
    status: 403,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** The credential is valid but its person is no longer an owner or admin of the workspace (not a 401: the client must keep its token). */
const connectLinkIssuerNotAdmin = {
  message: "Only an owner or admin of the workspace can issue connect links.",
  status: 403,
}

/** `POST /v1/connect-links`: provider not connectable by link, target missing, or the workspace policy refuses it. */
export const possibleErrorsOnCreatingConnectLink = {
  businessError,
  connectLinkIssuerNotAdmin,
  notFound,
  connectionNotOAuth,
  connectionNotConfigured,
  connectionProviderDedicatedOnly,
  channelHidden,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** The standing connect link is turned off or expired: read-only from then on (`connectLinkUnavailableException`). */
const connectLinkUnavailable = {
  message: "This connect link is no longer valid.",
  status: 410,
}

/** A channel asked for on a link is not connectable by link right now (`connectLinkProviderNotConnectableException`): remove it or fix it in Settings. */
const connectLinkProviderNotConnectable = {
  message:
    "A channel on this request cannot be connected by link right now. Remove it, or connect it in Settings first.",
  status: 422,
}

/** `POST /v1/connect-link-bundles`: the workspace is at its active-link cap (a 409, not a 429: waiting never frees a slot) or has no channel a link can connect. */
export const possibleErrorsOnCreatingConnectLinkBundle = {
  ...possibleErrorsOnCreatingResource,
  connectLinkIssuerNotAdmin,
  connectLinkProviderNotConnectable,
  connectLinkBundleLimitReached: {
    message:
      "This workspace already has the maximum number of active connect links. Turn off a link you no longer use, then create another. Waiting will not free a slot.",
    status: 409,
  },
  connectLinkNoChannelAvailable: {
    message:
      "This workspace has no channel that can be connected by link. Check that a channel is enabled and its app credentials are configured.",
    status: 409,
  },
} satisfies ErrorMap

/** `PUT`/`POST .../rotate` on a standing connect link: `expectedRevision` is stale (`connectLinkBundleStaleException`), or the link is off or expired. */
export const possibleErrorsOnEditingConnectLinkBundle = {
  ...possibleErrorsOnMutatingResource,
  connectLinkProviderNotConnectable,
  connectLinkBundleStale: {
    message: "This link was changed by someone else. Reload it and try again.",
    status: 409,
  },
  connectLinkUnavailable,
} satisfies ErrorMap

/** `DELETE /v1/connect-link-bundles/{id}`: an expired link is read-only. */
export const possibleErrorsOnRevokingConnectLinkBundle = {
  ...possibleErrorsOnMutatingResource,
  connectLinkUnavailable,
} satisfies ErrorMap

/** `POST /v1/line-channels`: credentials rejected by LINE, channel already connected elsewhere, LINE unavailable. */
export const possibleErrorsOnConnectingLine = {
  notFound,
  businessError,
  channelDuplicated: {
    message: "This account is already connected to another workspace.",
    status: 400,
  },
  connectionCredentialsRejected,
  connectionProviderUnavailable,
  channelHidden,
  lineWebhookRejected: {
    message: "LINE rejected the webhook URL",
    status: 400,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** A Zalo personal call (reconnect, phone lookup, friend request) Zalo answered. */
const zaloPersonalErrors = {
  zaloPersonalSessionExpired: {
    message: "Zalo no longer accepts this account's login. Scan a new QR code.",
    status: 409,
  },
  zaloPersonalRateLimited: {
    message: "Zalo is limiting this account. Wait a while before trying again.",
    status: 429,
  },
  zaloPersonalUnavailable: {
    message: "Could not reach Zalo. Try again shortly.",
    status: 503,
  },
  zaloPersonalRequestFailed: {
    message: "Zalo refused the request",
    status: 400,
  },
} satisfies ErrorMap

/** A TikTok personal call (reconnect) TikTok answered. */
const tiktokPersonalErrors = {
  tiktokPersonalSessionExpired: {
    message:
      "TikTok no longer accepts this account's login. Scan a new QR code.",
    status: 409,
  },
  tiktokPersonalUnavailable: {
    message: "Could not reach TikTok. Try again shortly.",
    status: 503,
  },
  tiktokPersonalRequestFailed: {
    message: "TikTok refused the request",
    status: 400,
  },
} satisfies ErrorMap

const tiktokPersonalProxyErrors = {
  tooManyRequests: {
    message: "Too many proxy tests. Wait a minute.",
    status: 429,
  },
  tiktokPersonalProxyFailed: {
    message: "The proxy does not work. Check it with tiktokPersonal.testProxy.",
    status: 400,
  },
  tiktokPersonalProxyRequired: {
    message:
      "A TikTok personal account connects through proxies: give proxyUrls.",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnStartingTiktokPersonalQrLogin = {
  notFound,
  businessError,
  channelHidden,
  ...tiktokPersonalProxyErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnTiktokPersonalRequest = {
  notFound,
  businessError,
  ...tiktokPersonalErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnTestingTiktokPersonalProxy = {
  businessError,
  tooManyRequests: tiktokPersonalProxyErrors.tooManyRequests,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnVerifyingTiktokPersonalQrLogin = {
  ...possibleErrorsOnMutatingResource,
  tiktokPersonalQrVerifyUnavailable: {
    message:
      "The QR login is not waiting for this step: check its status and verify.step with tiktokPersonal.getQrLogin (or the previous step is still running).",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnSettingTiktokPersonalProxy = {
  ...possibleErrorsOnTiktokPersonalRequest,
  ...tiktokPersonalProxyErrors,
} satisfies ErrorMap

/** TikTok personal old message sync: a contact import still holds the inbox (409). */
export const possibleErrorsOnSettingTiktokPersonalHistorySync = {
  ...possibleErrorsOnMutatingResource,
  coexistContactImportRunning: {
    message:
      "This account's contacts are still importing and its old message sync follows by itself: wait for it.",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnStartingZaloPersonalQrLogin = {
  notFound,
  businessError,
  channelHidden,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnZaloPersonalRequest = {
  notFound,
  businessError,
  ...zaloPersonalErrors,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

const zaloPersonalProxyTestRateLimited = {
  tooManyRequests: {
    message: "Too many proxy tests. Wait a minute.",
    status: 429,
  },
} satisfies ErrorMap

export const possibleErrorsOnTestingZaloPersonalProxy = {
  businessError,
  ...zaloPersonalProxyTestRateLimited,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnSettingZaloPersonalProxy = {
  ...possibleErrorsOnZaloPersonalRequest,
  ...zaloPersonalProxyTestRateLimited,
  zaloPersonalProxyFailed: {
    message: "The proxy does not work. Check it with zaloPersonal.testProxy.",
    status: 400,
  },
} satisfies ErrorMap

/** Twilio rejected the Account SID / Auth Token of a Voice connect (`TWILIO_AUTH_FAILED`). */
const twilioAuthFailed = {
  message: "Twilio rejected the Account SID or Auth Token",
  status: 422,
}

/** `POST /v1/voice-channels/twilio/numbers`: list a Twilio account's numbers. */
export const possibleErrorsOnListingTwilioNumbers = {
  notFound,
  businessError,
  connectionProviderUnavailable,
  TWILIO_AUTH_FAILED: twilioAuthFailed,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `POST /v1/voice-channels/twilio`: credentials rejected, channel hidden, Twilio unavailable. */
export const possibleErrorsOnConnectingTwilioVoice = {
  ...possibleErrorsOnListingTwilioNumbers,
  channelHidden,
} satisfies ErrorMap

/** Another connect (or disconnect) holds the per-account Twilio SMS lock. */
const smsConnectInProgress = {
  message:
    "Another connect for this Twilio account is in progress. Try again shortly.",
  status: 409,
}

/** `POST /v1/sms-channels/twilio`: credentials rejected, channel hidden, Twilio unavailable, account busy. */
export const possibleErrorsOnConnectingTwilioSms = {
  ...possibleErrorsOnListingTwilioNumbers,
  channelHidden,
  SMS_CONNECT_IN_PROGRESS: smsConnectInProgress,
} satisfies ErrorMap

/** `DELETE /v1/sms-channels/{id}`: unknown id, or the account lock is busy. */
export const possibleErrorsOnDeletingSmsChannel = {
  notFound,
  businessError,
  SMS_CONNECT_IN_PROGRESS: smsConnectInProgress,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** `POST /v1/voice-channels/audiocodes`: channel hidden or over quota; no provider call. */
export const possibleErrorsOnConnectingAudioCodesVoice = {
  notFound,
  businessError,
  channelHidden,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnReconnectingConnection = {
  connectionProviderDedicatedOnly,
  notFound,
  businessError,
  connectionNotOAuth,
  connectionNotConfigured,
  connectionProviderUnavailable,
  connectionManualTokenUpdateRequired,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnUpdatingConnection = {
  connectionProviderDedicatedOnly,
  notFound,
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** The session's `updateWhereStatusIn` status+unexpired guard didn't match — already advanced, cancelled, or expired — see `ConnectSessionService.attachAuthorization`/`claimAuthorization`/etc. */
const connectSessionExpired = {
  message: "This connect session is no longer active",
  status: 400,
}

export const possibleErrorsOnFindingConnectSession = {
  notFound,
  businessError,
} satisfies ErrorMap

export const possibleErrorsOnConnectingSessionTargets = {
  connectionProviderDedicatedOnly,
  notFound,
  businessError,
  connectSessionExpired,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

export const possibleErrorsOnCancelingConnectSession = {
  connectionProviderDedicatedOnly,
  notFound,
  businessError,
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/**
 * Messaging ads: every route that reads or writes through the Meta Graph API
 * resolves the integration's messaging-ads connection first and refuses with
 * 409 when it is missing, dead or undecryptable (reconnect in the builder).
 * A connection that works but lacks a permission is `adsReconnectRequired`.
 */
const messagingAdsReconnectRequired = {
  message:
    "The messaging-ads connection for this integration is missing, dead or undecryptable: reconnect it in the builder.",
  status: 409,
}

/** Checked before the first Meta write of a create or retry, so nothing is half-created. `data.reason` is `ads.getCampaignAdAccountDetails`'s `blocker`. */
const adAccountNotReady = {
  message:
    "The ad account cannot run ads right now (disabled, unsettled, in review, closed or without a payment method): fix it in Meta, then try again.",
  status: 422,
  data: adAccountNotReadyDataSchema,
}

const messagingAdInvalidRequest = {
  message: "The request is not valid for this channel or media.",
  status: 400,
}

export const possibleErrorsOnReadingMessagingAds = {
  ...possibleErrorsOnFindingResource,
  messagingAdsReconnectRequired,
  invalidRequest: messagingAdInvalidRequest,
} satisfies ErrorMap

export const possibleErrorsOnCreatingMessagingAd = {
  ...possibleErrorsOnCreatingResource,
  notFound,
  messagingAdsReconnectRequired,
  invalidRequest: messagingAdInvalidRequest,
  messagingAdPageMissing: {
    message: "The Facebook Page for this ad is missing or not fully connected.",
    status: 400,
  },
  messagingAdInstagramActorMissing: {
    message: "The Instagram account for this ad is missing.",
    status: 400,
  },
  messagingAdWhatsappPageRequired: {
    message:
      "A connected Messenger Page must be selected for a WhatsApp messaging ad.",
    status: 400,
  },
  messagingAdWhatsappPhoneMissing: {
    message: "The WhatsApp phone number for this ad is missing.",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnChangingMessagingAd = {
  ...possibleErrorsOnMutatingResource,
  messagingAdsReconnectRequired,
  messagingAdNotRetryable: {
    message: "This ad is already being retried or is not in a retryable state.",
    status: 409,
  },
  messagingAdNotPublishable: {
    message:
      "The campaign, ad set and ad must all be created before publishing.",
    status: 409,
  },
} satisfies ErrorMap

/**
 * The connection works but the ad network asked for a permission it lacks (its
 * own answer): reconnect, asking only for that permission. `data.network` names
 * the network. A dead connection is `messagingAdsReconnectRequired` instead.
 */
const adsReconnectRequired = {
  message:
    "The connection works but the ad network needs one more permission: reconnect it and try again.",
  status: 409,
  data: z.object({ network: z.string() }),
}

/** Creating the campaign itself (not the uploads that share the base set) also checks the ad account. */
export const possibleErrorsOnCreatingMessagingAdCampaign = {
  ...possibleErrorsOnCreatingMessagingAd,
  adAccountNotReady,
} satisfies ErrorMap

/** Retry re-runs channel-asset resolution and media preflight, so it can fail like create. A partnership ad's retry calls Meta with the permission it needs. */
export const possibleErrorsOnRetryingMessagingAd = {
  ...possibleErrorsOnChangingMessagingAd,
  adsReconnectRequired,
  adAccountNotReady,
  invalidRequest: messagingAdInvalidRequest,
  messagingAdPageMissing:
    possibleErrorsOnCreatingMessagingAd.messagingAdPageMissing,
  messagingAdInstagramActorMissing:
    possibleErrorsOnCreatingMessagingAd.messagingAdInstagramActorMissing,
  messagingAdWhatsappPageRequired:
    possibleErrorsOnCreatingMessagingAd.messagingAdWhatsappPageRequired,
  messagingAdWhatsappPhoneMissing:
    possibleErrorsOnCreatingMessagingAd.messagingAdWhatsappPhoneMissing,
} satisfies ErrorMap

/** Creator partnership ads: the Content Discovery read and the creative need `instagram_branded_content_ads_brand`. */
const partnershipAdsErrors = {
  adsReconnectRequired,
  messagingAdsReconnectRequired,
  messagingAdPageMissing:
    possibleErrorsOnCreatingMessagingAd.messagingAdPageMissing,
  messagingAdInstagramActorMissing:
    possibleErrorsOnCreatingMessagingAd.messagingAdInstagramActorMissing,
  partnershipBusinessMissing: {
    message:
      "The ad account is not owned by a Meta Business Manager, which creator posts need.",
    status: 422,
  },
} satisfies ErrorMap

export const possibleErrorsOnListingPartnershipContent = {
  ...possibleErrorsOnFindingResource,
  ...partnershipAdsErrors,
} satisfies ErrorMap

export const possibleErrorsOnCreatingPartnershipAd = {
  ...possibleErrorsOnCreatingResource,
  notFound,
  ...partnershipAdsErrors,
  adAccountNotReady,
  partnershipContentNotAdvertisable: {
    message: "Meta does not allow this creator post to be used in an ad.",
    status: 422,
  },
  partnershipBudgetInvalid: {
    message:
      "`dailyBudgetAmount` is not a plain decimal, or has more decimals than the ad account's currency has.",
    status: 422,
  },
  partnershipIdempotencyKeyReused: {
    message: "This idempotency key was used for a different request.",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnDeletingMessagingAd = {
  ...possibleErrorsOnDeletingResource,
  messagingAdsReconnectRequired,
} satisfies ErrorMap

/** A contact custom-field value that cannot be stored for the field's type. */
const invalidCustomFieldValue = {
  message: "The value is not valid for this custom field's type.",
  status: 400,
}

const invalidFieldOperation = {
  message:
    "The operation or its value does not fit this field's type; the message names the reason.",
  status: 400,
}

/** A member without the email-and-phone permission writing either (`contactEmailAndPhoneForbiddenException`). */
const emailAndPhoneForbidden = {
  message: "The caller may not edit contact emails and phone numbers",
  status: 403,
}

export const possibleErrorsOnWritingContactFields = {
  ...possibleErrorsOnMutatingResource,
  invalidCustomFieldValue,
  invalidFieldOperation,
} satisfies ErrorMap

/** Updating a contact's own columns: a member may not write email or phone. */
export const possibleErrorsOnUpdatingContact = {
  ...possibleErrorsOnWritingContactFields,
  emailAndPhoneForbidden,
} satisfies ErrorMap

/** Create-or-update by identifier: unknown `id:` contact (404), phone taken (422). */
export const possibleErrorsOnUpsertingContact = {
  ...possibleErrorsOnCreatingResource,
  emailAndPhoneForbidden,
  notFound,
  invalidCustomFieldValue,
  phoneExists: {
    message: "Phone number already exists",
    status: 422,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingContact = {
  ...possibleErrorsOnCreatingResource,
  emailAndPhoneForbidden,
  notFound,
  invalidCustomFieldValue,
} satisfies ErrorMap

export const possibleErrorsOnCreatingBotField = {
  ...possibleErrorsOnCreatingResource,
  notFound,
  invalidFieldOperation,
  // The shared number normalizer throws the custom-field code for both.
  invalidCustomFieldValue,
} satisfies ErrorMap

export const possibleErrorsOnSettingBotField = {
  ...possibleErrorsOnMutatingResource,
  invalidFieldOperation,
  invalidCustomFieldValue,
} satisfies ErrorMap

/** Deleting a resource installed from a template that forbids deletion. */
export const possibleErrorsOnDeletingTemplateResource = {
  ...possibleErrorsOnDeletingResource,
  templateAllowDeleteViolation: {
    message:
      "This resource was installed from a template that disallows deletion.",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingInFolder = {
  ...possibleErrorsOnCreatingResource,
  notFound,
} satisfies ErrorMap

/**
 * Vendor create/update enforce `Vendor_workspaceId_name_key`
 * (`vendorService` in packages/business/src/vendor/service.ts).
 */
const productVendorErrors = {
  productVendorDuplicated: {
    message: "A vendor with this name already exists",
    status: 400,
  },
  productVendorNameRequired: {
    message: "Vendor name is required",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingProductVendor = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnCreatingResource,
  ...productVendorErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingProductVendor = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnMutatingResource,
  ...productVendorErrors,
} satisfies ErrorMap

/**
 * Place category create/update enforce unique names per workspace
 * (`placeCategoryService` in packages/business/src/place-near-me).
 */
const placeCategoryErrors = {
  placeCategoryDuplicated: {
    message: "A place category with this name already exists",
    status: 409,
  },
  placeCategoryNameRequired: {
    message: "Place category name is required",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingPlaceCategory = {
  ...possibleErrorsOnCreatingResource,
  ...placeCategoryErrors,
} satisfies ErrorMap

export const possibleErrorsOnMutatingPlaceCategory = {
  ...possibleErrorsOnMutatingResource,
  ...placeCategoryErrors,
} satisfies ErrorMap

/** `ecommerceSettingsService.update` refuses a Pro setting the plan lacks. */
export const possibleErrorsOnUpdatingEcommerceSettings = {
  ...possibleErrorsOnMutatingResource,
  ecommerceProFeatureRequired: {
    message: "This setting needs a Pro plan",
    status: 403,
  },
  paymentProviderNotConnected: {
    message: "Connect this payment provider in Settings → Integrations first",
    status: 400,
  },
  paymentCurrencyUnsupported: {
    message: "The payment provider does not take payments in this currency",
    status: 400,
  },
  externalStoreNotConnected: {
    message:
      "Connect the Shopify or WooCommerce store before switching the store source to it",
    status: 400,
  },
} satisfies ErrorMap

/**
 * `orderService.place` (packages/business/src/order/service.ts) refuses an
 * order with these codes; see `packages/business/src/order/errors.ts`.
 */
/** Why a discount code cannot be used on an order. */
const discountCodeUseErrors = {
  discountCodeNotFound: {
    message: "This discount code does not exist",
    status: 404,
  },
  discountCodeInactive: {
    message: "This discount code is turned off",
    status: 400,
  },
  discountCodeNotStarted: {
    message: "This discount code is not valid yet",
    status: 400,
  },
  discountCodeExpired: {
    message: "This discount code has expired",
    status: 400,
  },
  discountCodeUsageLimitReached: {
    message: "This discount code has been used up",
    status: 400,
  },
  discountCodeAlreadyUsed: {
    message: "This discount code can be used once per customer",
    status: 400,
  },
  discountCodeNotEligible: {
    message: "This discount code is not available to this customer",
    status: 400,
  },
  discountCodeMinimumNotMet: {
    message: "The order does not meet the discount code's minimum",
    status: 400,
  },
  discountCodeNotApplicable: {
    message: "The discount code does not apply to anything in the order",
    status: 400,
  },
} satisfies ErrorMap

export const possibleErrorsOnCreatingDiscountCode = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnCreatingResource,
  discountCodeDuplicated: {
    message: "A discount code with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnMutatingDiscountCode = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnMutatingResource,
  discountCodeDuplicated: {
    message: "A discount code with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

export const possibleErrorsOnPlacingOrder = {
  ...possibleErrorsOnMutatingResource,
  ...discountCodeUseErrors,
  orderEmpty: { message: "An order needs at least one item", status: 400 },
  orderingUnavailable: {
    message: "The store is not taking orders right now",
    status: 400,
  },
  orderProductUnavailable: {
    message: "A product in the order is not available",
    status: 400,
  },
  orderOutOfStock: {
    message: "A product in the order is out of stock",
    status: 400,
  },
  orderBelowMinimum: {
    message: "The order is below the store minimum",
    status: 400,
  },
  orderBelowVendorMinimum: {
    message: "The items of a vendor are below its minimum order",
    status: 400,
  },
  orderShippingTypeUnavailable: {
    message: "The store does not offer this shipping type",
    status: 400,
  },
  paymentMethodUnavailable: {
    message: "The store does not take this payment method",
    status: 400,
  },
  orderPaymentContactRequired: {
    message: "An order paid online needs a contact",
    status: 400,
  },
  orderManualFieldsNotAllowed: {
    message:
      "A web shop order takes its prices, delivery cost and payment from the store",
    status: 400,
  },
  orderDiscountTooLarge: {
    message: "The discount is larger than the order's goods",
    status: 400,
  },
  orderPaymentNotManual: {
    message: "Only cash on delivery and bank transfer orders are marked paid",
    status: 409,
  },
} satisfies ErrorMap

/** Marking a cash or bank transfer order paid. */
export const possibleErrorsOnMarkingOrderPaid = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnMutatingResource,
  orderPaymentNotManual: {
    message: "Only cash on delivery and bank transfer orders are marked paid",
    status: 409,
  },
  orderAlreadyPaid: { message: "The order is already paid", status: 409 },
  orderNotConfirmed: {
    message: "Confirm the order before marking it paid",
    status: 409,
  },
  orderNotEditable: {
    message: "A completed or cancelled order can no longer be changed",
    status: 409,
  },
} satisfies ErrorMap

/** Correcting an open order's customer, address or note. */
export const possibleErrorsOnUpdatingOrderDetails = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnMutatingResource,
  orderNotEditable: {
    message: "A completed or cancelled order can no longer be changed",
    status: 409,
  },
} satisfies ErrorMap

/**
 * A store's Stripe or PayPal refusing or not answering — see
 * `packages/business/src/payment-provider/errors.ts`. `data.provider` says
 * which, `data.providerCode` the provider's own code.
 */
const paymentProviderErrors = {
  paymentProviderNotConnected: {
    message: "Connect this payment provider in Settings → Integrations first",
    status: 400,
  },
  paymentProviderCredentialsRejected: {
    message: "The payment provider refused the credentials",
    status: 400,
  },
  paymentProviderRejected: {
    message: "The payment provider refused the request",
    status: 400,
  },
  paymentProviderUnavailable: {
    message: "The payment provider is not answering; try again shortly",
    status: 503,
  },
  paymentAmountUnsupported: {
    message: "The payment provider cannot charge this amount exactly",
    status: 400,
  },
} satisfies ErrorMap

/** Connecting or disconnecting a store's Stripe or PayPal. */
export const possibleErrorsOnConnectingPaymentProvider = {
  ...possibleErrorsOnMutatingResource,
  ...paymentProviderErrors,
  stripePlatformNotConfigured: {
    message: "Stripe Connect is not set up on this platform",
    status: 400,
  },
  stripeAccountAlreadyConnected: {
    message: "This Stripe account is connected to another workspace",
    status: 409,
  },
  stripeSecretKeyInvalid: {
    message:
      "Not a Stripe secret key: paste sk_live_…, sk_test_… or a restricted rk_… key",
    status: 400,
  },
  paymentProviderInUse: {
    message:
      "Open orders still need this payment account; complete or cancel them first",
    status: 409,
  },
} satisfies ErrorMap

/** Accept/ship/conclude/cancel: a move the order's status does not allow. */
export const possibleErrorsOnTransitioningOrder = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnMutatingResource,
  ...paymentProviderErrors,
  orderInvalidStatusTransition: {
    message: "The order's current status does not allow this change",
    status: 409,
  },
  orderAwaitingPayment: {
    message: "The order is waiting for its online payment",
    status: 409,
  },
  orderRefundFailed: {
    message:
      "The payment could not be refunded, so the order was not cancelled",
    status: 502,
  },
  orderPaymentProcessing: {
    message: "A payment for this order is still being processed",
    status: 409,
  },
  orderPhoneRequired: {
    message:
      "The order has no customer phone number; add one before accepting it",
    status: 400,
  },
} satisfies ErrorMap

/** Deleting an order: a paid online order is cancelled (refunded) instead. */
export const possibleErrorsOnDeletingOrder = {
  ...externalStoreManagedErrors,
  ...possibleErrorsOnDeletingResource,
  ...paymentProviderErrors,
  orderPaidOnline: {
    message: "The order was paid online; cancel it to refund the payment",
    status: 409,
  },
} satisfies ErrorMap

/** Opening the provider's page for an order still waiting for its payment. */
export const possibleErrorsOnStartingOrderPayment = {
  ...possibleErrorsOnMutatingResource,
  ...paymentProviderErrors,
  orderPaymentNotOpen: {
    message: "This order cannot be paid online now",
    status: 409,
  },
  orderPaymentContactRequired: {
    message: "An order paid online needs a contact",
    status: 400,
  },
} satisfies ErrorMap

/**
 * Pipeline writes can fail with three 409s of their own. oRPC matches a thrown
 * error to its declaration by code and exact status, so they are declared here
 * rather than folded into `businessError`. The body-level idempotency conflict
 * has its own code: `idempotencyKeyReused` already means a reused
 * `Idempotency-Key` header (422).
 */
export const possibleErrorsOnMutatingPipeline = {
  notFound,
  businessError,
  stageBusy: {
    message: "The stage is being processed in the background",
    status: 409,
  },
  pipelineItemLimitReached: {
    message: "The contact already has the maximum number of open items",
    status: 409,
  },
  pipelineItemIdempotencyKeyConflict: {
    message: "This idempotency key was already used for another contact",
    status: 409,
  },
  ...possibleIdempotencyErrors,
} satisfies ErrorMap

/** Connect, sync and disconnect of the Shopify store source. */
export const possibleErrorsOnShopify = {
  ...possibleErrorsOnMutatingResource,
  shopifyNotConnected: {
    message: "Connect a Shopify store first",
    status: 400,
  },
  shopifyCredentialsInvalid: {
    message: "Shopify did not accept these credentials",
    status: 400,
  },
  shopifySyncInProgress: {
    message: "A Shopify sync is already running",
    status: 409,
  },
} satisfies ErrorMap

/** Connect, sync and disconnect of the WooCommerce store source. */
export const possibleErrorsOnWooCommerce = {
  ...possibleErrorsOnMutatingResource,
  woocommerceNotConnected: {
    message: "Connect a WooCommerce store first",
    status: 400,
  },
  woocommerceCredentialsInvalid: {
    message: "WooCommerce did not accept this connection",
    status: 400,
  },
  woocommerceSyncInProgress: {
    message: "A WooCommerce sync is already running",
    status: 409,
  },
} satisfies ErrorMap

/** Reading from the platform for a social account (a GET): the same codes as `possibleErrorsOnUsingSocialAccount`, with no write or idempotency codes. */
export const possibleErrorsOnReadingSocialAccount = {
  ...possibleErrorsOnFindingResource,
  providerUnavailable: possibleErrorsOnUsingSocialAccount.providerUnavailable,
  publishingSettingsNotSupported: {
    message: "This network has no publishing settings to read",
    status: 422,
  },
  socialAccountDisconnected:
    possibleErrorsOnUsingSocialAccount.socialAccountDisconnected,
  socialAccountNeedsReauth:
    possibleErrorsOnUsingSocialAccount.socialAccountNeedsReauth,
} satisfies ErrorMap

/**
 * Meta Business Agent: the named errors `metaBusinessAgentService` throws
 * (`packages/business/src/meta-business-agent/errors.ts`), with the status they
 * are thrown with. `busy` and `rateLimited` also carry a `Retry-After` header
 * (set by `setRetryAfterOnError`).
 */
const metaBusinessAgentFailures = {
  metaBusinessAgentTermsRequired: {
    message: "Accept Meta's Terms of Service for the business account first",
    status: 409,
  },
  metaBusinessAgentNoAccess: {
    message:
      "Meta refused the connection to this number: reconnect the channel",
    status: 409,
  },
  metaBusinessAgentNotSetUp: {
    message: "Set up Meta's AI agent for this number first",
    status: 409,
  },
  metaBusinessAgentRateLimited: {
    message: "Meta's AI agent service is rate limiting this number",
    status: 429,
  },
  metaBusinessAgentUnavailable: {
    message: "Meta's AI agent service did not answer",
    status: 502,
  },
  metaBusinessAgentBusy: {
    message: "Another change to this number's agent is running",
    status: 409,
  },
  metaBusinessAgentUnexpectedResponse: {
    message:
      "Meta's AI agent service answered in a way this platform cannot read",
    status: 502,
  },
} satisfies ErrorMap

/** Reads of a number's agent (overview, business info, FAQs, instructions). */
export const possibleErrorsOnMetaBusinessAgentRead = {
  notFound,
  ...metaBusinessAgentFailures,
} satisfies ErrorMap

/** Changes to a number's agent: Meta can refuse the content or a concurrent change. */
export const possibleErrorsOnMetaBusinessAgentWrite = {
  ...possibleErrorsOnMetaBusinessAgentRead,
  ...possibleIdempotencyErrors,
  metaBusinessAgentContentRejected: {
    message: "Meta rejected this content",
    status: 422,
  },
  metaBusinessAgentOutcomeUnknown: {
    message: "Meta may have applied this change but it could not be confirmed",
    status: 409,
  },
  metaBusinessAgentBusinessInfoReset: {
    message:
      "Meta reset the business info while clearing a field and could not save it back",
    status: 409,
  },
  conflict: {
    message: "Meta changed this at the same time",
    status: 409,
  },
} satisfies ErrorMap

/** Adding to the test list: Meta allows 20 entries. */
export const possibleErrorsOnMetaBusinessAgentTestNumbers = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  metaBusinessAgentTestNumbersFull: {
    message: "The test list is full",
    status: 409,
  },
} satisfies ErrorMap

/** Custom connections and their tools: the store's own connection is never editable. */
export const possibleErrorsOnMetaBusinessAgentConnectors = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  metaBusinessAgentConnectorManaged: {
    message: "This platform manages this connection: it cannot be changed here",
    status: 409,
  },
  metaBusinessAgentNameTaken: {
    message: "A connection or tool with this name already exists",
    status: 409,
  },
} satisfies ErrorMap

/** Reading one upload: the record may not exist. */
export const possibleErrorsOnMetaBusinessAgentFileUploadRead = {
  ...possibleErrorsOnMetaBusinessAgentRead,
  metaBusinessAgentUploadNotFound: {
    message: "Upload not found",
    status: 404,
  },
} satisfies ErrorMap

/** Knowledge files: an upload record and the checks before it reaches Meta. */
export const possibleErrorsOnMetaBusinessAgentFiles = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  ...possibleErrorsOnMetaBusinessAgentFileUploadRead,
  workspaceDeletionStarted: {
    message: "Workspace deletion is already in progress",
    status: 409,
  },
  metaBusinessAgentFileTooLarge: {
    message: "The file is larger than Meta accepts",
    status: 413,
  },
  metaBusinessAgentFileTypeUnsupported: {
    message: "Meta does not accept this file type",
    status: 422,
  },
  metaBusinessAgentTooManyUploads: {
    message: "Too many uploads are unfinished: wait for one to finish",
    status: 429,
  },
  metaBusinessAgentFileChanged: {
    message: "The file changed after it was uploaded",
    status: 409,
  },
} satisfies ErrorMap

/** Usage limits of the business portfolio. */
export const possibleErrorsOnMetaBusinessAgentBudget = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  metaBusinessAgentBudgetChanged: {
    message: "The budgets changed elsewhere: reload them",
    status: 409,
  },
  metaBusinessAgentBudgetInvalid: {
    message: "These budgets are not valid",
    status: 422,
  },
} satisfies ErrorMap

/** Turning the agent on or off. */
export const possibleErrorsOnMetaBusinessAgentRollout = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  metaBusinessAgentPaymentRequired: {
    message: "Meta needs a payment method on the business account",
    status: 409,
  },
  metaBusinessAgentRoutingSetupRequired: {
    message: "Finish the conversation routing setup for this number in Meta",
    status: 409,
  },
  metaBusinessAgentReviewRequired: {
    message: "Meta must review this number's agent first",
    status: 409,
  },
} satisfies ErrorMap

/** Connecting or disconnecting the store the agent reads products from. */
export const possibleErrorsOnMetaBusinessAgentStoreConnection = {
  ...possibleErrorsOnMetaBusinessAgentWrite,
  metaBusinessAgentStoreEmpty: {
    message: "Add at least one product to the store first",
    status: 409,
  },
} satisfies ErrorMap

/** AI Platform: turning it on while the workspace's platform has not set it up. */
export const possibleErrorsOnUpdatingAiPlatform = {
  ...possibleErrorsOnMutatingResource,
  aiPlatformNotConfigured: {
    message:
      "AI Platform is not set up for this workspace (`available` is false), so it cannot be turned on.",
    status: 422,
  },
} satisfies ErrorMap

/** AI file search: reads with a body and embeds the query. */
export const possibleErrorsOnSearchingAIFiles = {
  ...possibleErrorsOnReadingWithBody,
  ...aiFileEmbeddingErrors,
} satisfies ErrorMap
