import ky, { type KyInstance } from "ky"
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
  json?: unknown
  searchParams?: Record<string, string>
  /** One deadline for the whole call, request and body (ky clears its own once headers arrive). */
  timeoutMs?: number
}

const NO_CONTENT_STATUS = 204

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
      searchParams,
      timeoutMs = REQUEST_TIMEOUT_MS,
    }: MetaBusinessAgentRequest,
  ): Promise<z.output<TSchema>> {
    let body: unknown
    try {
      const response = await this.client[method](
        `${encodeURIComponent(entityId)}/${path}`,
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          ...(json === undefined ? {} : { json }),
          ...(searchParams ? { searchParams } : {}),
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
          originError: parsed.error,
        },
      )
    }
    return parsed.data
  }
}

export const metaBusinessAgentClient = new MetaBusinessAgentHttpClient()
