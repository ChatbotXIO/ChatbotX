/**
 * The only place that talks to the CRM for the flow step. Unlike
 * `leadConnectorRequest`, it keeps error bodies, because the person building
 * the flow needs them: they go to the caller and never to a server log.
 */
import {
  MediaEmptyBodyError,
  MediaTooLargeError,
  readBodyWithCap,
} from "@chatbotx.io/utils/media-download"
import ky from "ky"
import { z } from "zod"
import {
  LEADCONNECTOR_API_BASE_URL,
  LEADCONNECTOR_API_TIMEOUT_MS,
  LEADCONNECTOR_API_VERSION,
  LEADCONNECTOR_MAY_HAVE_SAVED,
} from "./constants"
import {
  addContactTagsRequest,
  buildCrmRequest,
  type CrmCall,
  type CrmRequest,
  contactFieldsBody,
  getContactRequest,
  InvalidCrmIdError,
} from "./crm-actions"
import type { LeadConnectorFailureKind } from "./errors"
import { leadConnectorLogger } from "./logger"

/**
 * Which fixed text `errorMessage` is, for callers that translate it. The codes
 * are part of `leadConnectorErrorCodes` in `@chatbotx.io/flow-config`.
 */
export type CrmErrorDetails = {
  code:
    | "unreachable"
    | "unreachableWrite"
    | "timeout"
    | "timeoutWrite"
    | "httpError"
    | "httpErrorWrite"
    | "crmErrorWrite"
    | "unreadable"
    | "unreadableWrite"
    | "responseTooLarge"
    | "invalidId"
    | "tagsAddedNotRead"
    | "unexpected"
  httpStatus?: number
}

export type CrmCallResult = {
  /**
   * The outcome; never derive it from `statusCode`. A delete that was retried
   * and then found nothing is done: `ok: true` with `statusCode: 404`.
   */
  ok: boolean
  /** Null when the CRM could not be reached. */
  statusCode: number | null
  durationMs: number
  /** The CRM's JSON, errors included. Undefined when it sent none. */
  body: unknown
  /** The CRM's own message, or fixed text. */
  errorMessage?: string
  /**
   * Only with fixed text: the CRM's own message has none, except
   * `crmErrorWrite`, where our text follows it.
   */
  errorDetails?: CrmErrorDetails
  partial?: "tagsNotAdded"
}

const STEP_TIMEOUT_MS = 30_000
/** The wait before each retry; its length is the retries one step may use. */
const RETRY_WAITS_MS = [1000, 3000]
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024
const MAX_ERROR_MESSAGE_LENGTH = 500

const HTTP_OK = 200
const HTTP_MULTIPLE_CHOICES = 300
const HTTP_NO_CONTENT = 204
const HTTP_NOT_FOUND = 404
const HTTP_TOO_MANY_REQUESTS = 429
const HTTP_SERVER_ERROR = 500

const FIXED_MESSAGES = {
  unreachable: "The CRM could not be reached",
  timeout: "The CRM did not answer in time",
  unreadable: "The CRM returned an unreadable response",
  unreadableWrite: `The CRM returned an unreadable response${LEADCONNECTOR_MAY_HAVE_SAVED}`,
  responseTooLarge: "The CRM returned a response that is too large",
  invalidId: "The CRM record id is not valid",
  unexpected: "The CRM request could not be completed",
  tagsAddedNotRead: "The tags were added, but the contact could not be read",
} as const satisfies Partial<Record<CrmErrorDetails["code"], string>>

/** The fixed text and its code, for an outcome. */
const fixedMessage = (code: keyof typeof FIXED_MESSAGES) => ({
  errorMessage: FIXED_MESSAGES[code],
  errorDetails: { code },
})

type Outcome = Omit<CrmCallResult, "durationMs"> & {
  kind?: LeadConnectorFailureKind
  /** The CRM accepted the request, but the connection broke before its answer ended. */
  isAnswerLost?: boolean
  /** A failed write that this or an earlier attempt may have carried out. */
  mayHaveSaved?: boolean
}

/** What the requests of one step share. */
type Step = { accessToken: string; deadline: number; retries: number }

// Contacts answer `{ error: {...} }`, opportunities `{ message }`. Other
// `details` and `meta` fields can name a different record, so none is read.
const contactErrorSchema = z.object({
  error: z.object({
    message: z.string().optional(),
    details: z
      .object({ errors: z.array(z.object({ message: z.string() })) })
      .optional()
      .catch(undefined),
  }),
})
const opportunityErrorSchema = z.object({
  message: z.union([z.string(), z.array(z.string())]),
})

const crmMessage = (body: unknown): string | undefined => {
  const contact = contactErrorSchema.safeParse(body)
  if (contact.success) {
    const { message, details } = contact.data.error
    return details?.errors.map((item) => item.message).join("; ") || message
  }
  const opportunity = opportunityErrorSchema.safeParse(body)
  if (opportunity.success) {
    return [opportunity.data.message].flat().join("; ")
  }
}

/** The parsed JSON with the token blanked out wherever it appears. */
const parseBody = (text: string, accessToken: string): unknown => {
  try {
    // Re-serialised first, so an escaped spelling of the token is matched too.
    const normalised = JSON.stringify(JSON.parse(text))
    return JSON.parse(
      accessToken
        ? normalised.replaceAll(
            JSON.stringify(accessToken).slice(1, -1),
            "[redacted]",
          )
        : normalised,
    )
  } catch {
    return
  }
}

const readText = async (response: Response) => {
  try {
    const bytes = await readBodyWithCap(response, {
      maxBytes: MAX_RESPONSE_BYTES,
      label: "CRM response",
    })
    return new TextDecoder().decode(bytes)
  } catch (error) {
    if (error instanceof MediaEmptyBodyError) {
      return ""
    }
    throw error
  }
}

const statusKind = (status: number): LeadConnectorFailureKind => {
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "rate_limited"
  }
  return status >= HTTP_SERVER_ERROR ? "unavailable" : "rejected"
}

const isSuccess = (status: number) =>
  status >= HTTP_OK && status < HTTP_MULTIPLE_CHOICES

const unreadable = (status: number, { isWrite }: CrmRequest): Outcome => ({
  ok: false,
  statusCode: status,
  body: undefined,
  ...fixedMessage(isWrite ? "unreadableWrite" : "unreadable"),
  kind: "unexpected_response",
})

const httpErrorMessage = (status: number) =>
  `The CRM returned an error (HTTP ${status})`

const toOutcome = (
  status: number,
  body: unknown,
  request: CrmRequest,
): Outcome => {
  if (isSuccess(status)) {
    return body === undefined
      ? unreadable(status, request)
      : { ok: true, statusCode: status, body }
  }
  const ownMessage = crmMessage(body)?.slice(0, MAX_ERROR_MESSAGE_LENGTH)
  return {
    ok: false,
    statusCode: status,
    body,
    ...(ownMessage
      ? { errorMessage: ownMessage }
      : {
          errorMessage: httpErrorMessage(status),
          errorDetails: { code: "httpError", httpStatus: status },
        }),
    kind: statusKind(status),
  }
}

/** The status is known, but its body is over the limit or never fully came. */
const toBodylessOutcome = (
  status: number,
  request: CrmRequest,
  isTooLarge: boolean,
): Outcome => {
  if (!isTooLarge) {
    const outcome = toOutcome(status, undefined, request)
    return isSuccess(status) ? { ...outcome, isAnswerLost: true } : outcome
  }
  if (isSuccess(status) && request.isWrite) {
    return unreadable(status, request)
  }
  return {
    ok: false,
    statusCode: status,
    body: undefined,
    ...fixedMessage("responseTooLarge"),
    kind: isSuccess(status) ? "unexpected_response" : statusKind(status),
  }
}

const sendOnce = async (
  accessToken: string,
  request: CrmRequest,
  timeoutMs: number,
): Promise<Outcome> => {
  const { method, path, searchParams, json } = request
  // One deadline for headers and body alike.
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  let statusCode: number | null = null
  try {
    const response = await ky(path, {
      baseUrl: LEADCONNECTOR_API_BASE_URL,
      method,
      headers: {
        Accept: "application/json",
        Version: LEADCONNECTOR_API_VERSION,
        Authorization: `Bearer ${accessToken}`,
      },
      searchParams,
      json,
      // The token must only ever reach the CRM's own host.
      redirect: "manual",
      retry: 0,
      throwHttpErrors: false,
      timeout: false,
      signal: controller.signal,
    })
    statusCode = response.status
    if (statusCode === HTTP_NO_CONTENT) {
      return { ok: true, statusCode, body: { success: true } }
    }
    const body = parseBody(await readText(response), accessToken)
    return toOutcome(statusCode, body, request)
  } catch (error) {
    // The error itself is dropped: its message can repeat the request.
    if (statusCode !== null) {
      return toBodylessOutcome(
        statusCode,
        request,
        error instanceof MediaTooLargeError,
      )
    }
    return {
      ok: false,
      statusCode: null,
      body: undefined,
      ...fixedMessage(controller.signal.aborted ? "timeout" : "unreachable"),
      kind: "unreachable",
    }
  } finally {
    clearTimeout(timer)
  }
}

/** The CRM may have acted on the request although no success came back. */
const isUncertain = ({ statusCode, kind, isAnswerLost }: Outcome) =>
  statusCode !== HTTP_TOO_MANY_REQUESTS &&
  (kind === "unreachable" || kind === "unavailable" || isAnswerLost === true)

const canRetry = (outcome: Outcome, { safeToRepeat }: CrmRequest) => {
  // A rate-limited call was not processed, so even a create may repeat it.
  if (outcome.statusCode === HTTP_TOO_MANY_REQUESTS) {
    return true
  }
  return safeToRepeat && isUncertain(outcome)
}

/** Whether a failed write may still have changed the CRM. */
const mayHaveSaved = (
  { ok, statusCode, kind }: Outcome,
  { isWrite }: CrmRequest,
  hasActedEarlier: boolean,
): boolean => {
  if (ok || !isWrite) {
    return false
  }
  // The CRM did not process this attempt, which says nothing of an earlier one.
  if (statusCode === HTTP_TOO_MANY_REQUESTS) {
    return hasActedEarlier
  }
  // A success with an unreadable body already has its own text.
  return kind === "unreachable" || kind === "unavailable"
}

/** The outcome's message, followed by the hint that the change may be there. */
const mayHaveSavedMessage = ({
  statusCode,
  errorMessage,
  errorDetails,
}: Outcome): Pick<CrmCallResult, "errorMessage" | "errorDetails"> => {
  if (!errorDetails) {
    return {
      errorMessage: `${errorMessage}${LEADCONNECTOR_MAY_HAVE_SAVED}`,
      errorDetails: { code: "crmErrorWrite" },
    }
  }
  if (statusCode === null) {
    const code = errorDetails.code === "timeout" ? "timeout" : "unreachable"
    return {
      errorMessage: `${FIXED_MESSAGES[code]}${LEADCONNECTOR_MAY_HAVE_SAVED}`,
      errorDetails: { code: `${code}Write` },
    }
  }
  return {
    errorMessage: `${httpErrorMessage(statusCode)}${LEADCONNECTOR_MAY_HAVE_SAVED}`,
    errorDetails: { code: "httpErrorWrite", httpStatus: statusCode },
  }
}

const send = async (
  step: Step,
  request: CrmRequest,
  mayHaveActed = false,
): Promise<Outcome> => {
  const remaining = step.deadline - Date.now()
  if (remaining <= 0) {
    return {
      ok: false,
      statusCode: null,
      body: undefined,
      ...fixedMessage("timeout"),
      kind: "unreachable",
      // Nothing was sent now, so only an earlier attempt can have acted.
      mayHaveSaved: request.isWrite && mayHaveActed,
    }
  }
  const outcome = await sendOnce(
    step.accessToken,
    request,
    Math.min(LEADCONNECTOR_API_TIMEOUT_MS, remaining),
  )
  // The earlier attempt deleted the record. The status stays the CRM's own.
  if (
    request.isDelete &&
    mayHaveActed &&
    outcome.statusCode === HTTP_NOT_FOUND
  ) {
    return { ok: true, statusCode: HTTP_NOT_FOUND, body: { success: true } }
  }
  const wait = RETRY_WAITS_MS[step.retries]
  if (
    outcome.ok ||
    wait === undefined ||
    !canRetry(outcome, request) ||
    Date.now() + wait >= step.deadline
  ) {
    return {
      ...outcome,
      mayHaveSaved: mayHaveSaved(outcome, request, mayHaveActed),
    }
  }
  step.retries += 1
  await new Promise((resolve) => setTimeout(resolve, wait))
  return send(step, request, mayHaveActed || isUncertain(outcome))
}

const savedContactSchema = z.looseObject({
  contact: z.looseObject({ id: z.string().min(1) }),
})
const addedTagsSchema = z.object({ tags: z.array(z.string()) })

/** The contact's response with the full tag list the tag call returned. */
const withTags = (body: unknown, tagBody: unknown): unknown => {
  const saved = savedContactSchema.safeParse(body)
  const added = addedTagsSchema.safeParse(tagBody)
  if (!(saved.success && added.success)) {
    return body
  }
  return {
    ...saved.data,
    contact: { ...saved.data.contact, tags: added.data.tags },
  }
}

/** Saves the contact, then adds its tags. */
const saveThenTag = async (
  step: Step,
  call: CrmCall,
  tags: string[],
): Promise<Outcome> => {
  const saved = await send(step, buildCrmRequest(call))
  if (!saved.ok) {
    return saved
  }
  const parsed = savedContactSchema.safeParse(saved.body)
  const tagged: Outcome = parsed.success
    ? await send(step, addContactTagsRequest(parsed.data.contact.id, tags))
    : {
        ok: false,
        statusCode: saved.statusCode,
        body: undefined,
        ...fixedMessage("unreadable"),
        kind: "unexpected_response",
      }
  if (!tagged.ok) {
    return { ...tagged, body: saved.body, partial: "tagsNotAdded" }
  }
  return { ...saved, body: withTags(saved.body, tagged.body) }
}

/** An update with only tags: there is nothing to save, so read the contact. */
const tagThenRead = async (
  step: Step,
  contactId: string,
  tags: string[],
): Promise<Outcome> => {
  const tagged = await send(step, addContactTagsRequest(contactId, tags))
  if (!tagged.ok) {
    return tagged
  }
  const read = await send(step, getContactRequest(contactId))
  if (!read.ok) {
    return { ...read, ...fixedMessage("tagsAddedNotRead") }
  }
  return { ...read, body: withTags(read.body, tagged.body) }
}

const perform = async (step: Step, call: CrmCall): Promise<Outcome> => {
  if (call.action === "updateContact" || call.action === "upsertContact") {
    const { tags } = call.contact
    if (tags?.length) {
      const hasFields = Object.values(contactFieldsBody(call.contact)).some(
        (value) => value !== undefined,
      )
      return call.action === "updateContact" && !hasFields
        ? tagThenRead(step, call.contactId, tags)
        : saveThenTag(step, call, tags)
    }
  }
  return await send(step, buildCrmRequest(call))
}

/**
 * Runs one CRM action within the step's time and retry limits. A CRM or
 * network failure is returned, never thrown.
 */
export const runCrmCall = async (
  accessToken: string,
  call: CrmCall,
): Promise<CrmCallResult> => {
  const startedAt = Date.now()
  const step: Step = {
    accessToken,
    deadline: startedAt + STEP_TIMEOUT_MS,
    retries: 0,
  }
  const performed = await perform(step, call).catch(
    (error): Outcome => ({
      ok: false,
      statusCode: null,
      body: undefined,
      ...fixedMessage(
        error instanceof InvalidCrmIdError ? "invalidId" : "unexpected",
      ),
      kind: "rejected",
    }),
  )
  const { kind, isAnswerLost, mayHaveSaved: isUnclear, ...outcome } = performed
  if (!outcome.ok) {
    leadConnectorLogger.warn(
      { action: call.action, status: outcome.statusCode, kind },
      "LeadConnector CRM call failed",
    )
  }
  return {
    ...outcome,
    // `partial` already says what was saved and what was not.
    ...(isUnclear && !outcome.partial ? mayHaveSavedMessage(performed) : {}),
    durationMs: Date.now() - startedAt,
  }
}
