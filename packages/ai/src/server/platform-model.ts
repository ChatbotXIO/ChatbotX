import {
  type AiPlatformAdmissionError,
  admitPlatformCall,
  isAiPlatformAdmissionError,
  isRequestNotSentError,
  type PlatformAdmission,
  type PlatformAiGrant,
  type PlatformCallMetadata,
} from "@chatbotx.io/business/ai-platform-credential"
import { capText, scrubSecretsInString } from "@chatbotx.io/logger"
import { logger } from "../logger"
import { toSanitizedErrorResponse } from "./platform-error-response"

type Fetch = typeof globalThis.fetch

/**
 * Wraps the fetch a provider SDK (or `ky`) uses so that every HTTP request made
 * with a platform key is admitted exactly once, right before it leaves the
 * process: the model gate and the quota reserve run in `admitPlatformCall`; a
 * refusal throws `AiPlatformAdmissionError` and nothing is sent. The handle is
 * then ended from the HTTP outcome:
 * - 2xx → `succeeded` at the headers (the body stream is never wrapped);
 * - ≥ 400 or a final 3xx → `released` (the provider did not serve it);
 * - fetch threw before the request left (DNS, refused/unreachable connect,
 *   connect timeout, TLS handshake) → `released`; any other throw → `unknown`
 *   (it may have been served);
 * - aborted before `baseFetch` → `released` (nothing left the process).
 * `settle`/`release` never reject and run outside the `try` around
 * `baseFetch`, so a write failure is never seen as a transport error
 * (the SDK would retry an already-served request). `baseFetch` is resolved per
 * call so it always wraps the current global fetch (or the one passed in,
 * e.g. the DALL·E patch).
 */
export function createPlatformAdmissionFetch(
  grant: PlatformAiGrant,
  call: PlatformCallMetadata,
  baseFetch?: Fetch,
): Fetch {
  return async (input, init) => {
    const signal = requestSignal(input, init)
    let admission: PlatformAdmission
    try {
      throwIfAborted(signal)
      admission = await admitPlatformCall(grant, call)
    } catch (error) {
      await discardRequestBody(input, init)
      throw error
    }
    // Admission may wait on a quota row lock while the SDK timeout runs: an
    // abort in that window must not be charged.
    if (signal?.aborted) {
      await admission.release()
      await discardRequestBody(input, init)
      throw abortError(signal)
    }
    let response: Response
    try {
      response = await (baseFetch ?? globalThis.fetch)(input, init)
    } catch (error) {
      await (isRequestNotSentError(error)
        ? admission.release()
        : admission.settle("unknown"))
      throw error
    }
    if (response.status >= 300) {
      await admission.release()
    } else {
      await admission.settle("succeeded")
    }
    return response.status >= 400
      ? await hidePlatformProviderError(response, grant)
      : response
  }
}

const requestSignal = (
  input: Parameters<Fetch>[0],
  init: Parameters<Fetch>[1],
): AbortSignal | undefined =>
  init?.signal ?? (input instanceof Request ? input.signal : undefined)

const abortError = (signal: AbortSignal): unknown =>
  signal.reason ?? new DOMException("This operation was aborted", "AbortError")

const throwIfAborted = (signal: AbortSignal | undefined): void => {
  if (signal?.aborted) {
    throw abortError(signal)
  }
}

const MAX_LOGGED_ERROR_CHARS = 2000

/**
 * The provider's own error text stays in the server log only; the SDK (and so
 * the workspace-facing Error Log) gets a body with the same shape but a generic
 * message. See `platform-error-response.ts`.
 */
async function hidePlatformProviderError(
  response: Response,
  grant: PlatformAiGrant,
): Promise<Response> {
  const bodyText = await response.text().catch(() => "")
  logger.warn(
    {
      workspaceId: grant.workspaceId,
      credentialKind: grant.credentialKind,
      provider:
        grant.credentialKind === "agent" ? grant.provider : grant.providerKind,
      status: response.status,
      providerError: capText(
        scrubSecretsInString(bodyText),
        MAX_LOGGED_ERROR_CHARS,
      ),
    },
    "Platform AI provider returned an error",
  )
  return toSanitizedErrorResponse(response, bodyText)
}

/**
 * A rejected request is never sent, so its body is never read. A `Request`
 * built from `FormData` (ky's multipart upload to Muse) keeps writing into its
 * body stream; left unread — or cancelled mid-write — undici later throws an
 * unhandled rejection that can take the worker down. Drain it instead: the
 * bytes are already in memory, nothing goes over the network.
 */
async function discardRequestBody(
  input: Parameters<Fetch>[0],
  init: Parameters<Fetch>[1],
): Promise<void> {
  if (input instanceof Request && input.body && !input.bodyUsed) {
    await input.arrayBuffer().catch(() => undefined)
  }
  if (init?.body instanceof ReadableStream) {
    await init.body.cancel().catch(() => undefined)
  }
}

const MAX_ERROR_DEPTH = 8

/**
 * Finds an admission rejection however the AI SDK wrapped it — `RetryError`
 * (`lastError`, `errors[]`), `APICallError` / generic `cause`, or the error a
 * `streamText` `onError` receives (`{ error }`).
 */
export function findAiPlatformError(
  error: unknown,
): AiPlatformAdmissionError | null {
  const seen = new Set<unknown>()
  const visit = (
    value: unknown,
    depth: number,
  ): AiPlatformAdmissionError | null => {
    if (!value || typeof value !== "object" || depth > MAX_ERROR_DEPTH) {
      return null
    }
    if (seen.has(value)) {
      return null
    }
    seen.add(value)
    if (isAiPlatformAdmissionError(value)) {
      return value
    }
    const record = value as {
      cause?: unknown
      lastError?: unknown
      errors?: unknown
      error?: unknown
    }
    for (const next of [record.cause, record.lastError, record.error]) {
      const found = visit(next, depth + 1)
      if (found) {
        return found
      }
    }
    if (Array.isArray(record.errors)) {
      for (const next of record.errors) {
        const found = visit(next, depth + 1)
        if (found) {
          return found
        }
      }
    }
    return null
  }
  return visit(error, 0)
}
