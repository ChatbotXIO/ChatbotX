import type {
  AdAccountBlocker,
  ATTACHMENT_UPLOAD_INVALID_CODE,
  AttachmentUploadInvalidReason,
  BroadcastPlanLimitData,
  BroadcastPlanLimitReason,
  CHANNEL_POST_SHARE_REFUSED_CODE,
  ContactActivityAdProvider,
  IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE,
  ImagesNotSupportedOnChannelReason,
  MEDIA_LIBRARY_FILE_INVALID_CODE,
  MediaLibraryFileInvalidReason,
  PRODUCT_MESSAGE_UNRESOLVABLE_CODE,
  ProductMessageUnresolvableReason,
  REVIEW_UNAVAILABLE_CODE,
  RestrictedBroadcastPlanPolicy,
  ReviewUnavailableReason,
} from "@chatbotx.io/database/partials"
import {
  type ParsedError,
  parseSdkError,
  SdkException,
  UNKNOWN_ERROR,
} from "@chatbotx.io/sdk"
import type { ChannelPostShareRefusalReason } from "@chatbotx.io/utils/channel-post"
import { DrizzleQueryError } from "drizzle-orm"

/**
 * Drizzle stringifies the failing SQL and every bound parameter into
 * `error.message`. Persisting that verbatim puts schema names and row IDs in
 * front of end users, so any message carrying this marker is replaced wholesale
 * rather than trimmed — a partial redaction still leaks the table layout.
 */
const QUERY_DUMP_REGEX = /failed\s+query:/i
const MAX_PUBLIC_ERROR_LENGTH = 500
const BEARER_TOKEN_REGEX = /\bBearer\s+[A-Za-z0-9._~+/=-]+/gi
// A provider or transport message may echo the request URL, which carries
// account ids and query parameters. Opt-in only (`redactUrls`): a persisted
// flow/webhook/import error names the endpoint the operator configured
// themselves, and stripping it there would take away the one detail that
// makes the failure diagnosable.
const URL_REGEX = /https?:\/\/\S+/gi
const AUTHORIZATION_CREDENTIAL_REGEX =
  /\bAuthorization\s*[:=]\s*(?:Basic|Bearer)\s+[A-Za-z0-9._~+/=-]+/gi
const SENSITIVE_ASSIGNMENT_REGEX =
  /(["']?)(access[_-]?token|refresh[_-]?token|auth[_-]?token|session[_-]?token|id[_-]?token|client[_-]?id[_-]?token|password|secret|client[_-]?secret|consumer[_-]?secret|app[_-]?secret|private[_-]?key|api[_-]?key|authorization)\1(\s*[:=]\s*)(?:(["'])[^"'\r\n]*\4|[^,\s}&]+)/gi
const SENSITIVE_QUERY_REGEX =
  /([?&](?:access_token|refresh_token|auth_token|session_token|id_token|client_id_token|token|password|secret|client_secret|consumer_secret|app_secret|private_key|api_key|authorization)=)[^&\s]+/gi

/** The SDK's "we could not parse a code out of this" sentinel. */
const UNKNOWN_UPSTREAM_CODE = -1

const trimmedText = (value: unknown): string | undefined => {
  const text = typeof value === "string" ? value.trim() : ""
  return text.length > 0 ? text : undefined
}

type SanitizeOptions = {
  maxLength?: number
  /**
   * Replace every absolute URL with `[url]`. On for the connect row, whose
   * `detail` comes straight from a provider response aimed at an OAuth
   * endpoint we own; off everywhere else, where the URL in the message is the
   * operator's own and is the point of the message.
   */
  redactUrls?: boolean
}

/**
 * Redacts credentials/tokens, flattens control characters and whitespace, and
 * caps the result. Exported so every surface that shows provider text to a
 * user — persisted error messages here, the connect-row `detail` in
 * `./inbox/connect-outcome.ts` — runs it through the same redactor instead of
 * hand-rolling a second, weaker one.
 */
export const sanitizePublicText = (
  value: string,
  options: SanitizeOptions = {},
): string => {
  const { maxLength = MAX_PUBLIC_ERROR_LENGTH, redactUrls = false } = options
  const withoutControlCharacters = Array.from(value, (character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127 ? " " : character
  }).join("")
  const withoutUrls = redactUrls
    ? withoutControlCharacters.replace(URL_REGEX, "[url]")
    : withoutControlCharacters
  const redacted = withoutUrls
    .replace(AUTHORIZATION_CREDENTIAL_REGEX, "Authorization: [REDACTED]")
    .replace(BEARER_TOKEN_REGEX, "Bearer [REDACTED]")
    .replace(
      SENSITIVE_ASSIGNMENT_REGEX,
      (
        _match,
        keyQuote: string,
        key: string,
        separator: string,
        valueQuote: string | undefined,
      ) =>
        `${keyQuote}${key}${keyQuote}${separator}${
          valueQuote ? `${valueQuote}[REDACTED]${valueQuote}` : "[REDACTED]"
        }`,
    )
    .replace(SENSITIVE_QUERY_REGEX, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim()
  return redacted.slice(0, maxLength)
}

/**
 * Channel failures are the ones a workspace can actually act on — an expired
 * token, a rejected image, a rate limit — so their text is preserved instead of
 * being replaced by a generic sentence.
 *
 * The mapped `message` often only names the failing call ("WhatsApp API call
 * failed"); the sentence Meta writes for end users arrives as `error_user_msg`
 * and is parked on `originError`, so that one leads. The upstream code is
 * appended when it is missing from the text, because it is what makes a report
 * traceable against Meta's docs and logs.
 */
const channelErrorMessage = (error: unknown): string | undefined => {
  if (!(error instanceof SdkException)) {
    return
  }
  const origin = error.getOriginError() as
    | { userTitle?: unknown; userMessage?: unknown }
    | undefined
  const detail =
    trimmedText(origin?.userMessage) ?? trimmedText(origin?.userTitle)
  const base = trimmedText(error.message)
  // Channel mappers that compose Meta's user sentence into `message` still park
  // a copy on `originError` for its structured fields, so appending it here
  // unconditionally would print that sentence twice.
  const extra =
    detail !== undefined && base?.includes(detail) ? undefined : detail
  const text = [base, extra].filter(Boolean).join(": ")
  if (!text) {
    return
  }
  const code = error.code
  const shouldAppendCode =
    (typeof code === "number" || typeof code === "string") &&
    code !== UNKNOWN_UPSTREAM_CODE &&
    !text.includes(String(code))
  return shouldAppendCode ? `${text} (code ${code})` : text
}

/**
 * Reduces a thrown value to something safe to persist and show to a user.
 *
 * Infrastructure failures collapse to `fallback`; everything else keeps its
 * message, which is what makes an error actionable (Meta's "(#100) The
 * parameter item_type is required" has to survive). Always log the original
 * error separately — this function is for the UI, not for diagnostics.
 */
export const toPublicErrorMessage = (
  error: unknown,
  fallback: string,
): string => {
  if (error instanceof DrizzleQueryError) {
    return fallback
  }
  const message =
    channelErrorMessage(error) ??
    (error instanceof ChatbotXException ? error.message : undefined)
  if (!message || QUERY_DUMP_REGEX.test(message)) {
    return fallback
  }
  return sanitizePublicText(message) || fallback
}

export class ChatbotXException extends Error {
  field?: string
  code = "systemError"
  httpStatusCode = 400
  /**
   * Structured params for a caller that wants to re-localize `message`
   * (e.g. `t(message, data)`) instead of showing the raw English string —
   * optional, so every existing throw site (plain-message `message`) stays
   * valid.
   */
  data?: Record<string, string | number>

  constructor(message: string, code?: string, httpStatusCode?: number) {
    super(message)

    this.name = this.constructor.name
    if (code) {
      this.code = code
    }
    if (httpStatusCode) {
      this.httpStatusCode = httpStatusCode
    }

    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, ChatbotXException)
    }
  }
}

/** A field operation the calculator rejected; `reason` is machine-readable. */
export const invalidFieldOperationException = (
  reason: string,
): ChatbotXException => {
  const exception = new ChatbotXException(
    `This operation cannot be applied to the field (${reason}).`,
    "invalidFieldOperation",
    400,
  )
  exception.data = { reason }
  return exception
}

/**
 * A bounded workspace purge reached its per-run limit while rows still
 * remain. The scheduled worker treats this as an expected, resumable state:
 * it keeps the durable purge fence and retries on its next run.
 */
export class WorkspacePurgeIncompleteError extends Error {
  readonly workspaceId: string
  readonly table: string

  constructor(workspaceId: string, table: string) {
    super(`Workspace purge is incomplete for ${table}`)
    this.name = this.constructor.name
    this.workspaceId = workspaceId
    this.table = table
    if (Error.captureStackTrace) {
      Error.captureStackTrace(this, WorkspacePurgeIncompleteError)
    }
  }
}

/** Code of `orderMarkNotSupportedException`, declared by `conversations.markOrder` / `unmarkOrder`. */
const ORDER_MARK_NOT_SUPPORTED_CODE = "orderMarkNotSupported"

/** The order mark exists on comment conversations only; a direct or email conversation cannot carry it. */
export const orderMarkNotSupportedException = () =>
  new ChatbotXException(
    "Only a comment conversation can be marked as an order created",
    ORDER_MARK_NOT_SUPPORTED_CODE,
    422,
  )

/** Code of `reviewActionNotSupportedException`, declared by `messages.create` and `messages.sendWhatsappTemplate`. */
const REVIEW_ACTION_NOT_SUPPORTED_CODE = "reviewActionNotSupported"
/** Code of `reviewReplyTargetRequiredException`, declared by `messages.create`. */
const REVIEW_REPLY_TARGET_REQUIRED_CODE = "reviewReplyTargetRequired"
/** Code of `reviewReplyTargetInvalidException`, declared by `messages.create`. */
const REVIEW_REPLY_TARGET_INVALID_CODE = "reviewReplyTargetInvalid"
/** Code of `reviewMessageNotModeratableException`, declared by `messages.delete` / `edit` / `changeAttributes`. */
const REVIEW_MESSAGE_NOT_MODERATABLE_CODE = "reviewMessageNotModeratable"

const reviewUnavailableCode: typeof REVIEW_UNAVAILABLE_CODE =
  "reviewUnavailable"

const reviewUnavailableMessages: Record<ReviewUnavailableReason, string> = {
  deleted: "This review was removed",
  detailsNotReceived:
    "The review details were not received, so there is no review message to reply to",
  inboxDisconnected: "The inbox of this review is disconnected",
  rootNotFound: "There is no review message you can reply to",
}

/** A review conversation accepts only a public reply to a message of its thread: no flow, products, post share, private reply, quick replies, caller attributes or template. */
export const reviewActionNotSupportedException = () =>
  new ChatbotXException(
    "This action is not supported in a review conversation",
    REVIEW_ACTION_NOT_SUPPORTED_CODE,
    422,
  )

/** A message in a review conversation must name the comment it answers, or it would go out as a direct message. */
export const reviewReplyTargetRequiredException = () =>
  new ChatbotXException(
    "A reply in a review conversation must name the message it answers (replyToMessageId and replyToMessageCreatedAt)",
    REVIEW_REPLY_TARGET_REQUIRED_CODE,
    422,
  )

/** The named reply target is not a live comment of this review conversation. */
export const reviewReplyTargetInvalidException = () =>
  new ChatbotXException(
    "The message to reply to is not a comment of this review conversation",
    REVIEW_REPLY_TARGET_INVALID_CODE,
    422,
  )

/** Incoming messages of a review conversation cannot be edited, deleted or have their attributes changed. */
export const reviewMessageNotModeratableException = () =>
  new ChatbotXException(
    "This message of a review conversation cannot be changed",
    REVIEW_MESSAGE_NOT_MODERATABLE_CODE,
    422,
  )

/**
 * A review cannot be replied to (or resolved for a reply): `reason` says why, so an
 * API caller can branch on it. Declared by `messages.create` and `reviews.reply`.
 */
export const reviewUnavailableException = (reason: ReviewUnavailableReason) => {
  const exception = new ChatbotXException(
    reviewUnavailableMessages[reason],
    reviewUnavailableCode,
    409,
  )
  exception.data = { reason }
  return exception
}

/** The conversation's contact inbox is not the inbox the review belongs to. */
export const reviewInboxMismatchException = () =>
  new ChatbotXException(
    "The inbox does not match the inbox of this review",
    "reviewInboxMismatch",
    422,
  )

/**
 * The ad network asked for a permission the stored connection lacks: reconnect
 * (asking only for that permission) and try again. Thrown only on the
 * network's own answer (`metaAdsCapability`), never guessed from the scopes.
 */
export const adsReconnectRequiredException = (
  network: ContactActivityAdProvider,
) => {
  const exception = new ChatbotXException(
    "The ad network needs one more permission: reconnect it and try again",
    "adsReconnectRequired",
    409,
  )
  exception.data = { network }
  return exception
}

/** The ad account cannot run a new ad (`data.reason`); thrown before any Meta write, so nothing is half-created. */
export const adAccountNotReadyException = (reason: AdAccountBlocker) => {
  const exception = new ChatbotXException(
    "The ad account cannot run ads right now: fix it in Meta and try again",
    "adAccountNotReady",
    422,
  )
  exception.data = { reason }
  return exception
}

export const workspaceDeletionStartedException = () =>
  new ChatbotXException(
    "Workspace deletion is already in progress",
    "workspaceDeletionStarted",
    409,
  )

/**
 * A count ran past its statement timeout. The caller can narrow the filter or
 * ask for `countMode: "bounded"`, which stops at a fixed cap.
 */
export const countTimeoutException = () =>
  new ChatbotXException(
    'Counting took too long. Narrow the filter, or use countMode "bounded" for a capped count.',
    "countTimeout",
    503,
  )

/**
 * A report ran past its statement timeout. The caller can narrow the date
 * range or the channel and try again.
 */
export const reportTimeoutException = () =>
  new ChatbotXException(
    "The report took too long. Narrow the date range or the channel.",
    "reportTimeout",
    503,
  )

/** The request field a broadcast validation failure points at. */
export type BroadcastValidationField =
  | "channel"
  | "subaction"
  | "flowId"
  | "templateId"
  | "targets"
  | "integrationWhatsappId"
  | "integrationMessengerId"
  | "audienceRangeEnd"
  | "recurrence"

/**
 * A rejected create/edit payload. Carries the offending field so the app
 * layer can surface it as a field-level form error instead of a toast.
 * `code` must stay `"validation"` — `isValidationException`
 * (`apps/builder/src/lib/errors/validation-exception.ts`) narrows on that
 * exact code before trusting `.field`.
 */
export class BroadcastValidationException extends ChatbotXException {
  declare readonly field: BroadcastValidationField

  constructor(message: string, field: BroadcastValidationField) {
    super(message, "validation", 422)
    this.field = field
  }
}

/**
 * A caller who may not view email, phone or WhatsApp ID tried to send, copy or
 * change an audience filter that uses them. Its own code, so the app layer can
 * show a translated message instead of this English text.
 */
export class BroadcastRestrictedFilterException extends ChatbotXException {
  constructor() {
    super(
      "This audience filter uses fields you cannot view, so it cannot be sent, copied or changed from your account.",
      "broadcastRestrictedFilter",
      403,
    )
  }
}

/** One destination a caller can name: what the error lists so it can choose. */
export type DestinationChoice = { channel: string; id: string; name: string }

/**
 * A 422 about which destinations a call is for (an unknown name, a name two
 * pages share, none ready). The choices are structured, not text: the API
 * answers `data: { fix, options, url? }` (see `toKnownOrpcError`), so an
 * agent reads ids and names without parsing a message.
 */
export class DestinationChoiceError extends ChatbotXException {
  readonly fix: string
  readonly options: DestinationChoice[]
  readonly url?: string

  constructor(props: {
    code: string
    fix: string
    message: string
    options: DestinationChoice[]
    url?: string
  }) {
    super(props.message, props.code, 422)
    this.fix = props.fix
    this.options = props.options
    this.url = props.url
  }
}

export const notFoundException = (message: string) =>
  new ChatbotXException(message, "notFound", 404)

/** A manual send past the channel's messaging window: nothing was queued. */
export const messagingWindowClosedException = (channel: string) =>
  new ChatbotXException(
    `The ${channel} messaging window is closed: the contact must message first to reopen it.`,
    "messagingWindowClosed",
    409,
  )

export const conflictException = (message: string, code: string) =>
  new ChatbotXException(message, code, 409)

/** A tenant's sub-account may not reuse the email of that tenant's own owner (the owner already signs in on the platform with it). */
export const tenantOwnerEmailReservedException = () =>
  conflictException(
    "This email belongs to the tenant owner and cannot be used for a sub-account",
    "tenantOwnerEmailReserved",
  )

/**
 * A field-scoped validation failure raised from inside a service. The
 * caller-facing action maps `error.field` back to a
 * `returnValidationErrors(schema, { [field]: { _errors: [message] } })`
 * payload, so the exact `field` name must match the form field it should
 * attach to.
 */
export const validationException = (
  field: string,
  message: string,
  data?: Record<string, string | number>,
) => {
  const error = new ChatbotXException(message, "validation", 422)
  error.field = field
  error.data = data
  return error
}

export const BROADCAST_PLAN_LIMIT_CODE = "broadcastPlanLimit"

const broadcastPlanLimitMessages: Record<
  BroadcastPlanLimitReason,
  (policy: RestrictedBroadcastPlanPolicy) => string
> = {
  sendRate: (policy) =>
    `The current plan sends broadcasts at up to ${policy.maxSendRatePerMinute} messages per minute`,
  activeBroadcasts: (policy) =>
    `The current plan runs up to ${policy.maxActiveBroadcasts} broadcast(s) at a time`,
}

export const broadcastPlanLimitException = (
  reason: BroadcastPlanLimitReason,
  ctx: {
    policy: RestrictedBroadcastPlanPolicy
    planName: string | null
  },
) => {
  const error = new ChatbotXException(
    broadcastPlanLimitMessages[reason](ctx.policy),
    BROADCAST_PLAN_LIMIT_CODE,
    403,
  )
  const planName = trimmedText(ctx.planName)
  const data = {
    reason,
    ...(planName ? { planName } : {}),
    maxSendRatePerMinute: ctx.policy.maxSendRatePerMinute,
    maxActiveBroadcasts: ctx.policy.maxActiveBroadcasts,
    displayedSendRatePerMinute: ctx.policy.display.sendRatePerMinute,
    upgradeSpeedMultiplier: ctx.policy.display.upgradeSpeedMultiplier,
  } satisfies BroadcastPlanLimitData
  error.data = data
  return error
}

export const channelDuplicatedException = () =>
  new ChatbotXException(
    "This account is already connected to another workspace.",
    "channelDuplicated",
  )

/**
 * The workspace's platform owner has no configured credential (Meta app,
 * WhatsApp Business app, etc.) for the channel being connected. Kept
 * distinct from a generic `ChatbotXException` so `toConnectSessionError`
 * (`packages/business/src/inbox/connect-outcome.ts`) can map it to the
 * `credentialMissing` session-error code without every call site having to
 * remember the exact code string.
 */
export const credentialMissingException = (message: string) =>
  new ChatbotXException(message, "credentialMissing")

/** The connect link was revoked, expired, already used, or bound to another session. */
export const connectLinkUnavailableException = () =>
  new ChatbotXException(
    "This connect link is no longer valid.",
    "connectLinkUnavailable",
    410,
  )

/** The bundle was edited or re-keyed since the caller read it (`expectedRevision` is stale). */
export const connectLinkBundleStaleException = () =>
  conflictException(
    "This link was changed by someone else. Reload it and try again.",
    "connectLinkBundleStale",
  )

/** The channel was removed from the link (possibly while the visitor was on the page). */
export const connectLinkBundleProviderUnavailableException = () =>
  conflictException(
    "This channel is no longer offered on this link.",
    "connectLinkBundleProviderUnavailable",
  )

/** The workspace already has the maximum number of active standing links. */
export const connectLinkBundleLimitReachedException = () =>
  conflictException(
    "This workspace already has the maximum number of active connect links. Turn off a link you no longer use, then create another. Waiting will not free a slot.",
    "connectLinkBundleLimitReached",
  )

/** No channel of this workspace can be connected by link right now (hidden, or no app credential configured). */
export const connectLinkNoChannelAvailableException = () =>
  conflictException(
    "This workspace has no channel that can be connected by link. Check that a channel is enabled and its app credentials are configured.",
    "connectLinkNoChannelAvailable",
  )

/** A channel asked for on a link cannot be connected by link right now (hidden, or no app credential): a typed 422 so a client can reload which channels are offered. */
export const connectLinkProviderNotConnectableException = (
  rejected: readonly string[],
) => {
  const error = new ChatbotXException(
    `These channels cannot be offered on a link right now: ${rejected.join(", ")}. Remove them, or connect them in Settings first.`,
    "connectLinkProviderNotConnectable",
    422,
  )
  error.field = "providers"
  return error
}

/** The user, workspace token or account token that issues a new link was deleted while the request ran. */
export const issuerCredentialGoneException = () =>
  new ChatbotXException(
    "The credential that issued this request is no longer valid",
    "INVALID_CHATBOT_TOKEN",
    401,
  )

/** The credential issuing a connect link is valid, but its person is no longer an owner or admin of the workspace. */
export const connectLinkIssuerNotAdminException = () =>
  new ChatbotXException(
    "Only an owner or admin of the workspace can issue connect links.",
    "connectLinkIssuerNotAdmin",
    403,
  )

/** Too many unfinished attempts on one link; retry once some finish or expire. */
export const connectLinkBundleBusyException = () =>
  new ChatbotXException(
    "Too many people are connecting through this link right now. Try again in a few minutes.",
    "connectLinkBundleBusy",
    429,
  )

/**
 * A connect flow's session (the `ConnectSession` row for Messenger/Instagram,
 * or a WhatsApp signup session) is missing, expired, or otherwise unusable —
 * a condition that makes every remaining request in a multi-select batch
 * pointless, not just the one item. See
 * `packages/business/src/inbox/connect-outcome.ts` for how this is turned
 * into a typed `sessionError` result instead of a thrown/rendered error.
 *
 * `code` defaults to "connectSessionExpired" (Messenger/Instagram's
 * `ConnectSession` row); pass "signupSessionExpired" for WhatsApp's
 * per-number signup-session claim, which is tracked as a distinct exception
 * code even though both map to the same `sessionExpired` client code.
 */
export const connectSessionExpiredException = (
  message: string,
  code:
    | "connectSessionExpired"
    | "signupSessionExpired" = "connectSessionExpired",
) => new ChatbotXException(message, code)

/**
 * The user cancelled the OAuth dialog (provider returned `?error=
 * access_denied`) — not an actual session expiry. Kept distinct from
 * {@link connectSessionExpiredException} so the `/select` page can redirect
 * back quietly (no `?error=` toast) instead of surfacing the generic
 * "Your session expired" message for a plain user cancel. See
 * `apps/builder/src/features/channel-connect/lib/select-page.tsx`'s
 * `connectSessionCancelled` branch for why it never follows
 * `ConnectSession.returnUrl` on this path.
 */
export const connectSessionCancelledException = () =>
  new ChatbotXException(
    "The connect session was cancelled.",
    "connectSessionCancelled",
  )

/**
 * The acting user resolved a workspace id that they are not a member of.
 * Kept distinct from the generic `notFoundException` so a connect flow can
 * map it to a specific, machine-readable session error instead of a vague
 * "not found".
 */
export const notWorkspaceMemberException = () =>
  new ChatbotXException(
    "You are not a member of this workspace.",
    "notWorkspaceMember",
    403,
  )

/**
 * A member without the `emailAndPhone` permission tried to write a contact's
 * email or phone: they cannot read those values either, so they cannot set them.
 */
export const contactEmailAndPhoneForbiddenException = () =>
  new ChatbotXException(
    "You do not have permission to edit contact emails and phone numbers.",
    "emailAndPhoneForbidden",
    403,
  )

/**
 * The enterprise license's deployment-wide pool is exhausted (as opposed to a
 * per-plan limit). The UI points at "buy more / contact sales".
 */
const licenseLimitReachedException = (metric: string) =>
  new ChatbotXException(
    `License limit reached for ${metric}. Buy more capacity or contact sales.`,
    "LICENSE_LIMIT_REACHED",
  )

/**
 * The exception for a refused quota consume: the license pool's when the
 * deployment level refused, else the plan's own `planException`.
 */
export const limitReachedFor = (
  level: string | undefined,
  metric: string,
  planException: () => ChatbotXException,
): ChatbotXException =>
  level === "deployment"
    ? licenseLimitReachedException(metric)
    : planException()

export const channelLimitReachedException = () =>
  new ChatbotXException(
    "Channel limit reached for this plan",
    "channelLimitReached",
  )

/**
 * A second "Generate/Regenerate summary" request arrived while another one
 * for the SAME call is still in flight (the in-flight lock in
 * `whatsappCallSummaryService.attachSummary` failed to acquire). 409 rather
 * than a generic error so a caller can show "already generating" instead of
 * a hard failure.
 */
export const summaryAlreadyGeneratingException = () =>
  new ChatbotXException(
    "A summary is already being generated for this call.",
    "summaryAlreadyGenerating",
    409,
  )

export const workspaceLimitReachedException = () =>
  new ChatbotXException(
    "Workspace limit reached for this plan",
    "workspaceLimitReached",
  )

/** The admin console's "create workspace for an owner" flow refuses a second workspace for an owner who already has a live one — one owner, one owned workspace. */
export const ownerAlreadyHasWorkspaceException = () =>
  new ChatbotXException(
    "This owner already has a workspace.",
    "ownerAlreadyHasWorkspace",
    409,
  )

/** A member email the admin console's create-workspace flow could not resolve to a user in the owner's tenant — only a root-tenant email auto-provisions; a reseller sub-tenant email must already exist. */
export const adminWorkspaceMemberNotFoundException = (email: string) =>
  new ChatbotXException(
    `No user found for "${email}" in this tenant.`,
    "memberNotFound",
    404,
  )

/** The owner's `teamMembers` plan limit has no room left for the owner plus every requested member added in the same batch. */
export const teamMembersLimitReachedException = () =>
  new ChatbotXException(
    "Team member limit reached for this plan",
    "teamMembersLimit",
  )

/**
 * `refresh`/`verify` fired against a `Connection` whose status is not one of
 * `ACTIVE_CONNECTION_STATUSES` (`connected`/`degraded`) — matches the FSM's
 * own precondition in `transitionConnection` (`state.ts`).
 */
export const connectionInactiveException = () =>
  new ChatbotXException(
    "This connection is not active.",
    "connectionInactive",
    409,
  )

/**
 * `refresh`/`verify` cannot run when a provider has no satellite store.
 * This is an expected unsupported operation for built-in connections such as
 * `chatbotx`, so clients receive a request error instead of a server failure.
 */
export const connectionNotConfiguredException = (provider: string) =>
  new ChatbotXException(
    `Connection provider "${provider}" is not configured.`,
    "connectionNotConfigured",
    400,
  )

/**
 * A provider whose connect lifecycle is owned by a dedicated, permission-gated
 * entry point (e.g. Google Ads: super admin only, never a support session) was
 * addressed through the generic connections API, which only checks workspace
 * membership.
 */
export const connectionProviderDedicatedOnlyException = (provider: string) =>
  new ChatbotXException(
    `Connection provider "${provider}" can only be managed from its dedicated settings page.`,
    "connectionProviderDedicatedOnly",
    403,
  )

export const connectionNotRefreshableException = (provider: string) =>
  new ChatbotXException(
    `Connection provider "${provider}" does not support refresh.`,
    "connectionNotRefreshable",
    400,
  )

/** The stored credential was pasted by a person (a Meta System User token): refresh and OAuth reconnect cannot replace it, only a new token can. */
export const connectionManualTokenUpdateRequiredException = () =>
  new ChatbotXException(
    "This connection uses a pasted token that cannot be refreshed or reconnected with a login. Paste a new token instead.",
    "connectionManualTokenUpdateRequired",
    409,
  )

/** This provider is already connected in this workspace — a fresh `connectFromCredentials`/OAuth-connect call would collide with the unique `(workspaceId, provider, sourceId)` key. */
export const connectionAlreadyConnectedException = () =>
  new ChatbotXException(
    "This provider is already connected in this workspace.",
    "connectionAlreadyConnected",
    409,
  )

/** Another request currently owns the short-lived lease for this target's connect attempt. */
export const connectionInProgressException = () =>
  new ChatbotXException(
    "A connection attempt for this target is already in progress.",
    "connectionInProgress",
    409,
  )

/** `connectFromCredentials` called against a provider whose `strategy` isn't `token`/`api_key`/`self_serve` (or one that never declared `fromCredentials`). */
export const connectionWrongStrategyException = (provider: string) =>
  new ChatbotXException(
    `Connection provider "${provider}" does not accept direct credentials.`,
    "connectionWrongStrategy",
    400,
  )

/** `provider.fromCredentials` rejected the supplied config with a live validation call (e.g. an invalid API key). */
export const connectionCredentialsRejectedException = (message: string) =>
  new ChatbotXException(message, "connectionCredentialsRejected", 400)

/** A provider could not complete a connect request due to a transient upstream or transport failure. */
export const connectionProviderUnavailableException = (
  httpStatusCode: 502 | 503,
) =>
  new ChatbotXException(
    "The provider is temporarily unavailable. Please try again.",
    "connectionProviderUnavailable",
    httpStatusCode,
  )

/** An Instagram connect asked for a login (`config.loginType`) the platform credential does not offer. */
export const instagramLoginUnavailableException = (loginType: string) =>
  new ChatbotXException(
    `Instagram login "${loginType}" is not configured on this platform.`,
    "instagramLoginUnavailable",
    400,
  )

/** `startSession`/`completeAuthorization` called against a provider with no `authorizeUrl`/`exchangeCode` handler — not an OAuth-strategy provider. */
export const connectionNotOAuthException = (provider: string) =>
  new ChatbotXException(
    `Connection provider "${provider}" does not support an OAuth connect flow.`,
    "connectionNotOAuth",
    400,
  )

/** The OAuth callback's `sessionId`/nonce did not resolve to a matching `ConnectSession` — a forged, stale, or already-consumed `state` parameter. */
export const connectionStateMismatchException = () =>
  new ChatbotXException(
    "This connect session could not be verified. Please start the connection again.",
    "connectionStateMismatch",
    400,
  )

/** `listCandidates`/`describe` returned nothing selectable after a successful code exchange. */
export const connectionNoCandidatesException = () =>
  new ChatbotXException(
    "No connectable accounts were found for this authorization.",
    "connectionNoCandidates",
    400,
  )

/** `reconnect`'s completion: the re-authorized account does not match the `Connection` being reconnected (user picked/granted the wrong account). */
export const connectionIdentityMismatchException = () =>
  new ChatbotXException(
    "The reauthorized account does not match the connection being reconnected.",
    "connectionIdentityMismatch",
    400,
  )

/** API-driven `POST /v1/connections` for a channel provider hidden by the tenant's channel-visibility policy (not already connected in this workspace) — a deliberate tightening for an unattended caller; the interactive builder UI grandfathers an already-connected channel instead of hiding it. */
export const channelHiddenException = (channel: string) =>
  new ChatbotXException(
    `The "${channel}" channel is not available for this workspace.`,
    "channelHidden",
    403,
  )

/**
 * Pinned to the constant the API error declaration uses (a type-only import, so
 * this module keeps no runtime dependency on the database partials).
 */
const productMessageUnresolvableCode: typeof PRODUCT_MESSAGE_UNRESOLVABLE_CODE =
  "productMessageUnresolvable"

/**
 * The message cannot be built right now. Permanent for this send — the author
 * has to change the message or the catalog — so it is not worth retrying.
 */
export class ProductMessageUnresolvableError extends ChatbotXException {
  readonly reason: ProductMessageUnresolvableReason

  constructor(
    reason: ProductMessageUnresolvableReason,
    productIds?: readonly string[],
  ) {
    // The reason rides in the message too: the inbox composer only receives the
    // message (not `data`), and the agent there needs to know what to fix.
    super(
      `Product message cannot be sent: ${reason}${
        productIds ? ` (${productIds.join(", ")})` : ""
      }`,
      productMessageUnresolvableCode,
      422,
    )
    this.reason = reason
    this.data = {
      reason,
      ...(productIds ? { productIds: productIds.join(",") } : {}),
    }
  }
}

const channelPostShareRefusedCode: typeof CHANNEL_POST_SHARE_REFUSED_CODE =
  "channelPostShareRefused"

/**
 * The post cannot be sent into this conversation. Permanent for this send (the
 * post, the inbox or the channel has to change), so it is not worth retrying.
 * `reason` is one of the typed refusals the composer, the API and a flow run
 * all report.
 */
export class ChannelPostShareRefusedError extends ChatbotXException {
  readonly reason: ChannelPostShareRefusalReason

  constructor(reason: ChannelPostShareRefusalReason) {
    // The reason rides in the message too: the inbox composer only receives the
    // message (not `data`), and the agent there needs to know what to fix.
    super(
      `The post cannot be sent: ${reason}`,
      channelPostShareRefusedCode,
      422,
    )
    this.reason = reason
    this.data = { reason }
  }
}

/**
 * The template cannot be sent from the contact's page or number: it is not
 * approved there, was deleted, or the page is no longer connected. Meta approves
 * a template for one Messenger Page or one WhatsApp Business account, so a flow,
 * sequence or broadcast that pins one reaches only contacts there. Permanent for
 * this send: the template, the connection or the audience has to change.
 */
export class MessageTemplateUnavailableError extends ChatbotXException {
  constructor(templateId: string) {
    super(
      `Template ${templateId} is not available on this contact's page or number.`,
      "messageTemplateUnavailable",
      422,
    )
  }
}

/**
 * The `ParsedError` a failed send records: the `message:failed` `errorData` and
 * a broadcast or sequence run's `errorContent`. A channel error keeps its parsed
 * provider fields. A `ChatbotXException` is a refusal we raise on purpose, so it
 * keeps its code and public message, and a new one reads correctly without
 * touching this function. Anything else stays `UNKNOWN_ERROR`: an unexpected
 * error's message can carry internals.
 */
export const parseSendError = async (error: unknown): Promise<ParsedError> => {
  if (error instanceof ChatbotXException) {
    return {
      message: toPublicErrorMessage(error, UNKNOWN_ERROR.message),
      code: error.code,
      statusCode: error.httpStatusCode,
      subcode: UNKNOWN_ERROR.subcode,
    }
  }
  return await parseSdkError(error)
}

const attachmentUploadInvalidCode: typeof ATTACHMENT_UPLOAD_INVALID_CODE =
  "attachmentUploadInvalid"

const ATTACHMENT_UPLOAD_INVALID_MESSAGES: Record<
  AttachmentUploadInvalidReason,
  string
> = {
  notFound: "No such attachment upload",
  notUploaded:
    "The attachment was not uploaded, or its upload expired: create the upload again",
  empty: "The uploaded attachment is empty",
  tooLarge: "The uploaded attachment is over the size limit",
  contentTypeMismatch: "The uploaded attachment is not the declared type",
  alreadyUsed:
    "A message already used this attachment upload; it may have been sent",
}

/** An `attachments[].uploadId` that cannot be sent, with the `reason` an API caller can branch on. */
export class AttachmentUploadInvalidError extends ChatbotXException {
  readonly uploadId: string
  readonly reason: AttachmentUploadInvalidReason

  constructor(props: {
    uploadId: string
    reason: AttachmentUploadInvalidReason
  }) {
    super(
      ATTACHMENT_UPLOAD_INVALID_MESSAGES[props.reason],
      attachmentUploadInvalidCode,
      422,
    )
    this.uploadId = props.uploadId
    this.reason = props.reason
    this.data = { uploadId: props.uploadId, reason: props.reason }
  }
}

const mediaLibraryFileInvalidCode: typeof MEDIA_LIBRARY_FILE_INVALID_CODE =
  "mediaLibraryFileInvalid"

const MEDIA_LIBRARY_FILE_INVALID_MESSAGES: Record<
  MediaLibraryFileInvalidReason,
  string
> = {
  notUploaded: "The file was not uploaded to this path",
  empty: "The uploaded file is empty",
  tooLarge: "The uploaded file is over the 50 MB limit",
}

/** A file registered in the Media Library that is missing, empty or over the limit. */
export class MediaLibraryFileInvalidError extends ChatbotXException {
  readonly reason: MediaLibraryFileInvalidReason

  constructor(props: { reason: MediaLibraryFileInvalidReason }) {
    super(
      MEDIA_LIBRARY_FILE_INVALID_MESSAGES[props.reason],
      mediaLibraryFileInvalidCode,
      422,
    )
    this.reason = props.reason
    this.data = { reason: props.reason }
  }
}

const imagesNotSupportedOnChannelCode: typeof IMAGES_NOT_SUPPORTED_ON_CHANNEL_CODE =
  "imagesNotSupportedOnChannel"

/**
 * The channel can't deliver the images on this send (Threads, Instagram or
 * TikTok comment replies) or more images than it carries. Refused before any
 * row exists instead of letting the channel handler drop them silently.
 */
export class ImagesNotSupportedOnChannelError extends ChatbotXException {
  readonly reason: ImagesNotSupportedOnChannelReason

  constructor(props: {
    reason: ImagesNotSupportedOnChannelReason
    channel: string
    max: number
  }) {
    super(
      props.reason === "imagesNotSupported"
        ? `The ${props.channel} channel can't send images here`
        : `The ${props.channel} channel can send at most ${props.max} image(s) here`,
      imagesNotSupportedOnChannelCode,
      422,
    )
    this.reason = props.reason
    this.data = {
      reason: props.reason,
      channel: props.channel,
      max: props.max,
    }
  }
}

/**
 * A manual (Inbox) or API send into a Voice conversation: a phone call carries
 * no typed messages. Bot/automation sends are never refused.
 */
export class VoiceSendNotSupportedError extends ChatbotXException {
  constructor() {
    super(
      "Messages can't be sent into a voice call",
      "VOICE_SEND_NOT_SUPPORTED",
      422,
    )
  }
}

/**
 * A manual (Inbox) or API send to an SMS contact who has not opted in
 * (`Contact.smsOptIn`). Bot sends are gated by the worker instead.
 */
/**
 * Manual sends (Inbox, API) are refused before anything is queued, a "send
 * flow" included, so the fix it names is an automation, never a manual send.
 */
export const SMS_OPT_IN_REQUIRED_MESSAGE =
  "This contact has not opted in to SMS. Messages and flows can't be sent to them from the Inbox or the API until an automation opts them in, such as a flow with the Set SMS Opt-In step triggered by their own text or run on another channel."

export class SmsOptInRequiredError extends ChatbotXException {
  constructor() {
    super(SMS_OPT_IN_REQUIRED_MESSAGE, "SMS_OPT_IN_REQUIRED", 422)
  }
}

/** A manual or API send with an attachment into an SMS conversation: SMS carries text only. */
export class SmsAttachmentsNotSupportedError extends ChatbotXException {
  constructor() {
    super(
      "SMS can only send text. Remove the attachment and send the text alone.",
      "SMS_ATTACHMENTS_NOT_SUPPORTED",
      422,
    )
  }
}

/** The owner's own Meta app is used by Pages connected with a System User token, so its app id cannot be replaced while they exist. */
export const metaOwnAppInUseException = (connectedPageCount: number) => {
  const exception = new ChatbotXException(
    "This Meta app is used by connected Pages. Disconnect them first.",
    "metaOwnAppInUse",
    409,
  )
  exception.data = { connectedPageCount }
  return exception
}

/**
 * The pasted token was issued to a Meta app the account does not hold (or, for an
 * update, to another app than the Page's). `app` names the app the token belongs
 * to when Meta said (`data.appId`, `data.appName`), so the owner can add the app
 * and the others see which app it was.
 */
export const metaTokenForAnotherAppException = (app?: {
  appId: string
  appName: string | null
}) => {
  const exception = new ChatbotXException(
    app
      ? `This token belongs to the Meta app ${app.appName ?? app.appId} (ID ${app.appId}), which is not available for this account or Page.`
      : "This token belongs to a different Meta app than the one available for this account or Page.",
    "metaTokenForAnotherApp",
    400,
  )
  if (app) {
    exception.data = { appId: app.appId, appName: app.appName ?? "" }
  }
  return exception
}

/** Meta reports the pasted token invalid or expired; `data` carries Meta's code and subcode when it gave them. */
export const metaTokenInvalidException = (meta?: {
  code?: number
  subcode?: number
}) => {
  const exception = new ChatbotXException(
    "Meta rejected this token: it is invalid or expired.",
    "metaTokenInvalid",
    400,
  )
  const data = {
    ...(meta?.code === undefined ? {} : { metaCode: meta.code }),
    ...(meta?.subcode === undefined ? {} : { metaSubcode: meta.subcode }),
  }
  if (Object.keys(data).length > 0) {
    exception.data = data
  }
  return exception
}

/** The token is valid but is not a System User token (a personal or Page token was pasted). */
export const metaTokenNotSystemUserException = () =>
  new ChatbotXException(
    "This is not a System User token.",
    "metaTokenNotSystemUser",
    400,
  )

/** The System User token lacks permissions the connection needs; `data.missingScopes` is a comma-separated list. */
export const metaTokenMissingScopesException = (missingScopes: string[]) => {
  const exception = new ChatbotXException(
    "The token is missing required permissions.",
    "metaTokenMissingScopes",
    400,
  )
  exception.data = { missingScopes: missingScopes.join(",") }
  return exception
}

/** A Page connected with one System User cannot take the token of another: connect it again instead. */
export const messengerSystemUserMismatchException = () =>
  new ChatbotXException(
    "This Page was connected with a different System User.",
    "messengerSystemUserMismatch",
    409,
  )

/** Meta rejected the credentials of the platform's own Meta app (wrong secret, or an app id that no longer exists); `data.appId` names the app. */
export const metaAppCredentialsInvalidException = (appId: string) => {
  const exception = new ChatbotXException(
    "The Meta app this workspace uses is misconfigured. Contact support.",
    "metaAppCredentialsInvalid",
    400,
  )
  exception.data = { appId }
  return exception
}

/** The own Meta app's id or secret changed while a Page was being connected with it: start again. */
export const metaOwnAppChangedException = () =>
  new ChatbotXException(
    "The Meta app changed while this Page was being connected. Try again.",
    "metaOwnAppChanged",
    409,
  )
