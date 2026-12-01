import {
  externalAgentCatalogService,
  externalAgentConnectorService,
} from "@chatbotx.io/business"
import { ChatbotXException } from "@chatbotx.io/business/errors"
import { toLoggableDatabaseError } from "@chatbotx.io/database/client"
import type { ExternalAgentConnectorModel } from "@chatbotx.io/database/types"
import { zodBigintIdAsString } from "@chatbotx.io/utils"
import { z } from "zod"
import { logger } from "@/lib/log"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"
import {
  getGuestClientIp,
  UNKNOWN_CLIENT_IP,
} from "@/lib/rate-limit/guest-rate-limit"

const BEARER_TOKEN_SHAPE = /^cbx_agt_[A-Za-z0-9_-]{43}$/
const AUTHORIZATION_SCHEME = /^Bearer +(\S+)$/i

/**
 * Per 10-second window, see `checkApiRateLimit`. Meta calls from its own egress
 * addresses, shared by every merchant it serves, so the per-IP bucket is a
 * flood guard well above one merchant's traffic, not a per-store budget. The
 * per-connector budget is the store's: a customer message costs a handful of
 * tool calls, so 300 per 10 s (30 per second) carries a very busy store.
 */
const PREAUTH_LIMIT_PER_IP = 1000
const PREAUTH_LIMIT_UNKNOWN_IP = 3000
const CONNECTOR_LIMIT = 300

const MAX_KEYWORD_LENGTH = 100
const MAX_PRODUCT_LIMIT = 10

const ERROR_CODE = {
  unauthorized: "UNAUTHORIZED",
  forbidden: "FORBIDDEN",
  notFound: "NOT_FOUND",
  invalidRequest: "INVALID_REQUEST",
  rateLimited: "RATE_LIMITED",
  systemError: "SYSTEM_ERROR",
} as const
type ErrorCode = (typeof ERROR_CODE)[keyof typeof ERROR_CODE]

type ErrorResponse = { status: number; code: ErrorCode; message: string }

const INVALID_REQUEST_EXCEPTION_CODE = "externalAgentInvalidRequest"

const UNAUTHORIZED: ErrorResponse = {
  status: 401,
  code: ERROR_CODE.unauthorized,
  message: "A valid access token is required",
}
const SYSTEM_ERROR: ErrorResponse = {
  status: 500,
  code: ERROR_CODE.systemError,
  message: "Please retry",
}

/** How each business error code reaches the caller; anything unlisted is a 500. */
const ERROR_RESPONSE_BY_EXCEPTION_CODE: Readonly<
  Record<string, ErrorResponse>
> = {
  [INVALID_REQUEST_EXCEPTION_CODE]: {
    status: 400,
    code: ERROR_CODE.invalidRequest,
    message: "The request parameters are not valid",
  },
  notFound: {
    status: 404,
    code: ERROR_CODE.notFound,
    message: "Not found",
  },
  externalAgentScopeMissing: {
    status: 403,
    code: ERROR_CODE.forbidden,
    message: "This access token may not read this data",
  },
  externalAgentWorkspaceFrozen: {
    status: 403,
    code: ERROR_CODE.forbidden,
    message: "The store is not available",
  },
}

const NO_STORE = { "Cache-Control": "no-store" }

const failure = (
  { status, code, message }: ErrorResponse,
  headers?: Record<string, string>,
) =>
  Response.json(
    { error: { code, message } },
    { status, headers: { ...NO_STORE, ...headers } },
  )

const rateLimited = (retryAfter: number) =>
  failure(
    {
      status: 429,
      code: ERROR_CODE.rateLimited,
      message: "Too many requests",
    },
    { "Retry-After": String(retryAfter) },
  )

const invalidRequestException = () =>
  new ChatbotXException(
    "The request parameters are not valid",
    INVALID_REQUEST_EXCEPTION_CODE,
    400,
  )

const parseOrThrow = <T>(schema: z.ZodType<T>, input: unknown): T => {
  const parsed = schema.safeParse(input)
  if (!parsed.success) {
    throw invalidRequestException()
  }
  return parsed.data
}

const productSearchSchema = z.object({
  q: z.string().trim().min(1).max(MAX_KEYWORD_LENGTH),
  limit: z
    .string()
    .regex(/^\d{1,2}$/)
    .transform(Number)
    .pipe(z.number().int().min(1).max(MAX_PRODUCT_LIMIT))
    .optional(),
})
const productIdSchema = zodBigintIdAsString()

export type ExternalAgentOperation = (input: {
  connector: ExternalAgentConnectorModel
  request: Request
}) => Promise<unknown>

export const searchProductsOperation: ExternalAgentOperation = ({
  connector,
  request,
}) => {
  const { searchParams } = new URL(request.url)
  const { q, limit } = parseOrThrow(productSearchSchema, {
    q: searchParams.get("q") ?? undefined,
    limit: searchParams.get("limit") ?? undefined,
  })
  return externalAgentCatalogService.listProducts({
    connector,
    keyword: q,
    limit,
  })
}

/** Validated before any lookup: a malformed id never reaches the query. */
export const getProductOperation =
  (productId: string): ExternalAgentOperation =>
  ({ connector }) =>
    externalAgentCatalogService.getProduct({
      connector,
      productId: parseOrThrow(productIdSchema, productId),
    })

export const getStoreOperation: ExternalAgentOperation = ({ connector }) =>
  externalAgentCatalogService.getStore({ connector })

const readBearerToken = (request: Request): string | null => {
  const header = request.headers.get("authorization") ?? ""
  const token = AUTHORIZATION_SCHEME.exec(header)?.[1]
  return token && BEARER_TOKEN_SHAPE.test(token) ? token : null
}

const toErrorResponse = (err: unknown): ErrorResponse =>
  (err instanceof ChatbotXException
    ? ERROR_RESPONSE_BY_EXCEPTION_CODE[err.code]
    : undefined) ?? SYSTEM_ERROR

/**
 * Answers one call from Meta's Business Agent: authenticate by the issued
 * bearer token, bound abuse, run the read-only operation and serialize it.
 * Nothing is cached and the token is never logged (the request is not either).
 * Every authentication failure answers the same 401, so a caller cannot tell a
 * wrong, a revoked and an unknown token apart.
 */
export const handleExternalAgentRequest = async (input: {
  request: Request
  operation: ExternalAgentOperation
}): Promise<Response> => {
  const { request, operation } = input
  try {
    const token = readBearerToken(request)
    if (!token) {
      return failure(UNAUTHORIZED, { "WWW-Authenticate": "Bearer" })
    }

    const clientIp = getGuestClientIp(request.headers)
    const preauth = await checkApiRateLimit({
      scope: "external-agent-preauth",
      key: clientIp,
      limit:
        clientIp === UNKNOWN_CLIENT_IP
          ? PREAUTH_LIMIT_UNKNOWN_IP
          : PREAUTH_LIMIT_PER_IP,
    })
    if (preauth.limited) {
      return rateLimited(preauth.retryAfter)
    }

    const connector =
      await externalAgentConnectorService.findActiveByToken(token)
    if (!connector) {
      return failure(UNAUTHORIZED, { "WWW-Authenticate": "Bearer" })
    }

    const perConnector = await checkApiRateLimit({
      scope: "external-agent",
      key: connector.id,
      limit: CONNECTOR_LIMIT,
    })
    if (perConnector.limited) {
      return rateLimited(perConnector.retryAfter)
    }

    const body = await operation({ connector, request })
    return Response.json(body, { headers: NO_STORE })
  } catch (err) {
    const response = toErrorResponse(err)
    if (response === SYSTEM_ERROR) {
      logger.error(
        { err: toLoggableDatabaseError(err) },
        "External agent request failed",
      )
    }
    return failure(response)
  }
}
