import ky from "ky"
import type { z } from "zod"
import {
  LEADCONNECTOR_API_BASE_URL,
  LEADCONNECTOR_API_TIMEOUT_MS,
  LEADCONNECTOR_API_VERSION,
} from "./constants"
import { LeadConnectorApiError, type LeadConnectorFailureKind } from "./errors"
import { oauthErrorSchema } from "./schemas"

const HTTP_BAD_REQUEST = 400
const HTTP_UNAUTHORIZED = 401
const HTTP_TOO_MANY_REQUESTS = 429
const HTTP_SERVER_ERROR = 500
const HTTP_BAD_GATEWAY = 502
const HTTP_UNAVAILABLE = 503

type RequestOptions = {
  method?: "get" | "post" | "delete"
  accessToken?: string
  form?: Record<string, string>
  json?: Record<string, string>
  searchParams?: Record<string, string>
  timeoutMs?: number
}

const failureKind = (
  status: number,
  payload: unknown,
): LeadConnectorFailureKind => {
  if (status === HTTP_TOO_MANY_REQUESTS) {
    return "rate_limited"
  }
  if (status >= HTTP_SERVER_ERROR) {
    return "unavailable"
  }
  const parsed = oauthErrorSchema.safeParse(payload)
  if (!parsed.success) {
    return "rejected"
  }
  const { error, error_description } = parsed.data
  const description = error_description?.toLowerCase() ?? ""
  if (status === HTTP_BAD_REQUEST && error === "invalid_grant") {
    return "dead_grant"
  }
  if (status === HTTP_UNAUTHORIZED) {
    if (description.includes("invalid refresh token")) {
      return "dead_grant"
    }
    if (description.includes("invalid client")) {
      return "rejected_client"
    }
  }
  return "rejected"
}

const send = async (path: string, options: RequestOptions) => {
  try {
    const response = await ky(path, {
      baseUrl: LEADCONNECTOR_API_BASE_URL,
      method: options.method ?? "get",
      headers: {
        Accept: "application/json",
        Version: LEADCONNECTOR_API_VERSION,
        ...(options.accessToken
          ? { Authorization: `Bearer ${options.accessToken}` }
          : {}),
      },
      ...(options.form ? { body: new URLSearchParams(options.form) } : {}),
      ...(options.json ? { json: options.json } : {}),
      ...(options.searchParams ? { searchParams: options.searchParams } : {}),
      // A 307/308 would repeat the body, with its secrets, to another host.
      redirect: "manual",
      retry: 0,
      throwHttpErrors: false,
      // One deadline for headers and body alike.
      timeout: false,
      signal: AbortSignal.timeout(
        options.timeoutMs ?? LEADCONNECTOR_API_TIMEOUT_MS,
      ),
    })
    const payload: unknown = await response.json().catch(() => undefined)
    return { ok: response.ok, status: response.status, payload }
  } catch (error) {
    // Only the error's name: its message can repeat the request.
    const name = error instanceof Error ? error.name : "UnknownError"
    throw new LeadConnectorApiError(
      `LeadConnector could not be reached (${name})`,
      HTTP_UNAVAILABLE,
      "unreachable",
    )
  }
}

export const leadConnectorRequest = async <T>(
  path: string,
  schema: z.ZodType<T>,
  options: RequestOptions = {},
): Promise<T> => {
  const { ok, status, payload } = await send(path, options)
  if (!ok) {
    const kind = failureKind(status, payload)
    throw new LeadConnectorApiError(
      `LeadConnector returned ${status} (${kind})`,
      status,
      kind,
    )
  }
  const parsed = schema.safeParse(payload)
  if (!parsed.success) {
    throw new LeadConnectorApiError(
      "LeadConnector returned an unexpected response",
      HTTP_BAD_GATEWAY,
      "unexpected_response",
    )
  }
  return parsed.data
}
