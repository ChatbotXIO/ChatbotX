import ky, { isHTTPError, type KyInstance, TimeoutError } from "ky"
import { parseOriginError, TelegramAPIException } from "../exception"
import { logger } from "./logger"

const UPLOAD_TIMEOUT_MS = 120_000

type GetOptions = {
  searchParams?: Record<string, string>
}

type PostOptions = {
  json?: unknown
}

class TelegramHttpClient {
  private readonly client: KyInstance

  constructor(botToken: string) {
    this.client = ky.create({
      baseUrl: `https://api.telegram.org/bot${botToken}/`,
      timeout: 30_000,
      retry: {
        limit: 3,
        methods: ["get", "post"],
        statusCodes: [408, 413, 429, 500, 502, 503, 504],
        backoffLimit: 1000,
      },
      hooks: {
        beforeError: [
          ({ error, request }) => {
            if (isHTTPError(error)) {
              logger.error(
                {
                  url: request.url,
                  method: request.method,
                },
                `HTTP ${error.response.status}: ${error.response.statusText}`,
              )
            }
            return error
          },
        ],
      },
    })
  }

  private toException(error: unknown): TelegramAPIException {
    const sdkException = parseOriginError(error)

    return new TelegramAPIException(
      sdkException.message ?? "Telegram API call failed",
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

  get<T>(endpoint: string, options?: GetOptions): Promise<T> {
    return this.request(() => this.client.get(endpoint, options).json<T>())
  }

  post<T>(endpoint: string, options?: PostOptions): Promise<T> {
    return this.request(() => this.client.post(endpoint, options).json<T>())
  }

  /**
   * A multipart upload; ky sets the boundary when `Content-Type` is unset.
   * Up to 50 MB goes up, so it gets a longer timeout, and a 413 (the file is
   * too big) is not retried. A timeout is reported as a 504 (a network error)
   * rather than falling back to a bad-request status.
   */
  async postFormData<T>(endpoint: string, body: FormData): Promise<T> {
    try {
      return await this.request(() =>
        this.client
          .post(endpoint, {
            body,
            headers: { "Content-Type": undefined },
            timeout: UPLOAD_TIMEOUT_MS,
            retry: {
              limit: 3,
              methods: ["post"],
              statusCodes: [408, 429, 500, 502, 503, 504],
              backoffLimit: 1000,
            },
          })
          .json<T>(),
      )
    } catch (error) {
      const origin =
        error instanceof TelegramAPIException ? error.getOriginError() : error
      if (origin instanceof TimeoutError) {
        // No origin, so `rescue` keeps the 504 (see there).
        throw new TelegramAPIException(
          "Telegram upload timed out",
          504,
          "uploadTimeout",
        )
      }
      throw error
    }
  }
}

export const createTelegramClient = (botToken: string): TelegramHttpClient =>
  new TelegramHttpClient(botToken)
