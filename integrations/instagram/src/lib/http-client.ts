import { scrubSecretsInString } from "@chatbotx.io/logger"
import { UNKNOWN_ERROR } from "@chatbotx.io/sdk"
import ky, { isHTTPError, type KyInstance } from "ky"
import { API_URL, INSTAGRAM_OAUTH_URL } from "../constants"
import {
  type ChannelErrorSource,
  InstagramAPIException,
  isUnsupportedFieldError,
  parseOriginError,
} from "../exception"
import type { InstagramAuthValue } from "../schema"
import { logger } from "./logger"

const EXPECTED_POLICY_ERRORS: ReadonlyArray<{
  code: number
  subCode?: number
}> = [{ code: 230 }, { code: 100, subCode: 33 }]

export function isExpectedPolicyError(
  source: Pick<ChannelErrorSource, "code" | "subCode">,
): boolean {
  const code = Number(source.code)
  if (Number.isNaN(code)) {
    return false
  }
  const subCode =
    source.subCode === null || source.subCode === undefined
      ? undefined
      : Number(source.subCode)
  return EXPECTED_POLICY_ERRORS.some(
    (entry) =>
      entry.code === code &&
      (entry.subCode === undefined || entry.subCode === subCode),
  )
}

function sanitizeRequestUrl(url: string | undefined): string | undefined {
  if (!url) {
    return
  }
  try {
    const parsedUrl = new URL(url)
    return `${parsedUrl.origin}${parsedUrl.pathname}`
  } catch {
    return
  }
}

export function logChannelError(
  source: ChannelErrorSource,
  context: { url?: string; method?: string },
): void {
  const payload = {
    url: sanitizeRequestUrl(context.url),
    method: context.method,
    httpStatus: source.httpStatusCode,
    code: source.code,
    subCode: source.subCode,
    type: source.type,
  }

  if (isExpectedPolicyError(source) || isUnsupportedFieldError(source)) {
    logger.warn(
      payload,
      `Instagram API expected policy error: ${scrubSecretsInString(source.message ?? "unknown")}`,
    )
    return
  }

  logger.error(
    payload,
    `Instagram API error: ${scrubSecretsInString(source.message ?? "unknown")}`,
  )
}

type HttpClientConfig = {
  baseUrl: string
  timeout?: number
  retries?: number
  retryDelay?: number
}

type GetOptions = {
  headers?: Record<string, string>
  searchParams?: Record<string, string>
}

type PostOptions = {
  headers?: Record<string, string>
  json?: unknown
  body?: URLSearchParams | string
  searchParams?: Record<string, string>
  retry?: number
}

type DeleteOptions = {
  headers?: Record<string, string>
  searchParams?: Record<string, string>
  json?: unknown
}

class InstagramHttpClient {
  private readonly client: KyInstance

  constructor(config: HttpClientConfig) {
    this.client = ky.create({
      baseUrl: config.baseUrl,
      timeout: config.timeout ?? 30_000,
      retry: {
        limit: config.retries ?? 3,
        methods: ["get", "post", "put", "delete"],
        statusCodes: [408, 413, 429, 500, 502, 503, 504],
        backoffLimit: config.retryDelay ?? 1000,
      },
    })
  }

  private toException(error: unknown): InstagramAPIException {
    const sdkException = parseOriginError(error)

    logChannelError(sdkException, {
      url: isHTTPError(error) ? error.request.url : undefined,
      method: isHTTPError(error) ? error.request.method : undefined,
    })

    return new InstagramAPIException(
      sdkException.message ?? UNKNOWN_ERROR.message,
      sdkException.httpStatusCode,
      sdkException.code,
      sdkException.subCode,
      sdkException.type,
      error,
    )
  }

  private async request<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call()
    } catch (error) {
      throw this.toException(error)
    }
  }

  get<T>(url: string, options?: GetOptions): Promise<T> {
    return this.request(() => this.client.get(url, options).json<T>())
  }

  getWithHeaders<T>(
    url: string,
    options?: GetOptions,
  ): Promise<{ data: T; headers: Headers }> {
    return this.request(async () => {
      const response = await this.client.get(url, options)
      const data = await response.json<T>()
      return { data, headers: response.headers }
    })
  }

  post<T>(url: string, options?: PostOptions): Promise<T> {
    return this.request(() => this.client.post(url, options).json<T>())
  }

  /** Like `post` but also returns the response `Headers` (quota headers). */
  postWithHeaders<T>(
    url: string,
    options?: PostOptions,
  ): Promise<{ data: T; headers: Headers }> {
    return this.request(async () => {
      const response = await this.client.post(url, options)
      const data = await response.json<T>()
      return { data, headers: response.headers }
    })
  }

  delete<T>(url: string, options?: DeleteOptions): Promise<T> {
    return this.request(() => this.client.delete(url, options).json<T>())
  }
}

export const instagramBusinessClient = new InstagramHttpClient({
  baseUrl: API_URL,
  timeout: 30_000,
  retries: 3,
  retryDelay: 1000,
})

export const instagramOAuthClient = new InstagramHttpClient({
  baseUrl: INSTAGRAM_OAUTH_URL,
  timeout: 30_000,
  retries: 2,
  retryDelay: 1000,
})

export const instagramUnifiedGraphClient = new InstagramHttpClient({
  baseUrl: "https://graph.facebook.com",
  timeout: 30_000,
  retries: 3,
  retryDelay: 1000,
})

export const getInstagramGraphClient = (
  auth: Pick<InstagramAuthValue, "metadata">,
): InstagramHttpClient =>
  getInstagramGraphClientForLoginType(auth.metadata.loginType)

export const getInstagramGraphClientForLoginType = (
  loginType: InstagramAuthValue["metadata"]["loginType"],
): InstagramHttpClient =>
  loginType === "unified"
    ? instagramUnifiedGraphClient
    : instagramBusinessClient

export const getInstagramAccountNode = (
  auth: Pick<InstagramAuthValue, "metadata">,
): string => (auth.metadata.loginType === "unified" ? auth.metadata.igId : "me")

export const instagramCoexistGraphClient = new InstagramHttpClient({
  baseUrl: API_URL,
  // 60s, matching `facebookCoexistGraphClient`: the coexist/contact-scan walk
  // pulls conversation pages at Graph's page-size ceiling, which routinely
  // takes longer than the 30s default on a large account. Retry stays with the
  // handler (`withInlineRetry` + bounded scheduler attempts).
  timeout: 60_000,
  retries: 0,
})

export const instagramUnifiedCoexistGraphClient = new InstagramHttpClient({
  baseUrl: "https://graph.facebook.com",
  timeout: 60_000,
  retries: 0,
})
