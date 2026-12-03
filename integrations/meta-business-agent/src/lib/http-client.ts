import ky, { type KyInstance, type Options } from "ky"
import type { z } from "zod"
import { API_URL, API_VERSION, REQUEST_TIMEOUT_MS } from "../constants"
import {
  MetaBusinessAgentException,
  toMetaBusinessAgentException,
} from "../exception"

/** Who the call is for: the channel entity (e.g. a WhatsApp phone number id) and its token. */
export type MetaBusinessAgentCredentials = {
  entityId: string
  accessToken: string
}

export type MetaBusinessAgentRequest = MetaBusinessAgentCredentials & {
  method: "get" | "post" | "put" | "delete"
  /** Entity-relative path, e.g. `agent_config/faq`. */
  path: string
  /** Query string; `undefined` values are left out. */
  searchParams?: Record<string, string | number | boolean | undefined>
  /** A JSON body. Use `body` instead for anything that is not JSON. */
  json?: unknown
  /** A non-JSON body, e.g. a multipart stream. Never together with `json`. */
  body?: Options["body"]
  /** Extra headers (e.g. a multipart `Content-Type`). `Authorization` is always ours. */
  headers?: Record<string, string>
  /** Required by fetch when `body` is a stream. */
  duplex?: "half"
  /** One deadline for the whole call, request and body (ky clears its own once headers arrive). */
  timeoutMs?: number
}

const NO_CONTENT_STATUS = 204

type SearchParams = NonNullable<MetaBusinessAgentRequest["searchParams"]>

const definedParams = (
  params: SearchParams,
): Record<string, string | number | boolean> => {
  const defined: Record<string, string | number | boolean> = {}
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
}

class MetaBusinessAgentHttpClient {
  private readonly client: KyInstance

  constructor() {
    this.client = ky.create({
      baseUrl: API_URL,
      timeout: REQUEST_TIMEOUT_MS,
      retry: { limit: 0 },
      headers: { "X-API-Version": API_VERSION },
    })
  }

  /** Sends the call and validates the body; a 204 resolves to `undefined`. */
  async request<TSchema extends z.ZodType>(
    schema: TSchema,
    {
      method,
      path,
      entityId,
      accessToken,
      json,
      body: requestBody,
      headers,
      duplex,
      searchParams,
      timeoutMs = REQUEST_TIMEOUT_MS,
    }: MetaBusinessAgentRequest,
  ): Promise<z.output<TSchema>> {
    let body: unknown
    try {
      const response = await this.client[method](
        `${encodeURIComponent(entityId)}/${path}`,
        {
          headers: { ...headers, Authorization: `Bearer ${accessToken}` },
          ...(json === undefined ? {} : { json }),
          ...(requestBody === undefined ? {} : { body: requestBody }),
          ...(duplex === undefined ? {} : { duplex }),
          ...(searchParams === undefined
            ? {}
            : { searchParams: definedParams(searchParams) }),
          // Overrides the instance default for this call.
          timeout: timeoutMs,
          // Ky clears its timeout once headers arrive; aborting this signal
          // also errors a body read still in flight.
          signal: AbortSignal.timeout(timeoutMs),
        },
      )
      body =
        response.status === NO_CONTENT_STATUS
          ? undefined
          : await response.json()
    } catch (error) {
      throw toMetaBusinessAgentException(error)
    }

    const parsed = schema.safeParse(body)
    if (!parsed.success) {
      // A 2xx we cannot read: Meta applied the call, we just cannot confirm what.
      throw new MetaBusinessAgentException(
        { httpStatusCode: 502, detail: parsed.error.message },
        {
          code: "invalidResponse",
          outcomeUnknown: true,
        },
      )
    }
    return parsed.data
  }
}

export const metaBusinessAgentClient = new MetaBusinessAgentHttpClient()
