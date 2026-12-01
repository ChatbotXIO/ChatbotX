import { HTTPError } from "ky"
import { z } from "zod"
import { sanitizeSensitiveText } from "./lib/error-sanitizer"

type ThreadsExceptionOptions = {
  code?: string | number
  httpStatusCode?: number
  subCode?: string | number | null
  type?: string
}

const threadsApiErrorBodySchema = z.object({
  error: z
    .object({
      message: z.string().optional(),
      code: z.union([z.string(), z.number()]).optional(),
      error_subcode: z.union([z.string(), z.number()]).optional(),
      type: z.string().optional(),
    })
    .optional(),
})

export class ThreadsException extends Error {
  code?: string | number
  httpStatusCode?: number
  subCode?: string | number | null
  type?: string
  originError?: unknown

  constructor(message: string, options: ThreadsExceptionOptions = {}) {
    super(message)
    this.name = "ThreadsException"
    this.code = options.code
    this.httpStatusCode = options.httpStatusCode
    this.subCode = options.subCode
    this.type = options.type
  }

  setOriginError(originError: unknown) {
    this.originError = originError
    return this
  }
}

function normalizeThreadsError(
  error: unknown,
): ThreadsExceptionOptions & { message: string } {
  if (error instanceof HTTPError) {
    // ky consumes the response body into `error.data`; `response.json()` fails.
    const apiError = threadsApiErrorBodySchema.safeParse(error.data).data?.error
    return {
      message: sanitizeSensitiveText(apiError?.message ?? error.message),
      code: apiError?.code,
      subCode: apiError?.error_subcode,
      type: apiError?.type,
      httpStatusCode: error.response.status,
    }
  }

  const message = sanitizeSensitiveText(
    error instanceof Error ? error.message : String(error),
  )
  return { message }
}

export async function rescue<T>(
  endpoint: string,
  run: () => Promise<T>,
): Promise<T> {
  try {
    return await run()
  } catch (error) {
    if (error instanceof ThreadsException) {
      throw error
    }

    const normalized = normalizeThreadsError(error)
    throw new ThreadsException(
      `Threads API error at ${endpoint}: ${normalized.message}`,
      normalized,
    ).setOriginError(error)
  }
}
