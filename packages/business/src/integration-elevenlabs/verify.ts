import { toLogSafeError } from "@chatbotx.io/logger"
import { ELEVENLABS_BASE_URL } from "@chatbotx.io/utils/elevenlabs"
import ky, { HTTPError } from "ky"
import { logger } from "../logger"

const VERIFY_TIMEOUT_MS = 10_000
const REJECTED_STATUSES = [401, 403]

export type ElevenLabsKeyValidation = "valid" | "invalid" | "unknown"

/** A 429 is asked once more after a little over a second. */
const RETRY_AFTER_RATE_LIMIT_MS = 1100
const RATE_LIMITED_STATUS = 429

const listOneVoice = (apiKey: string) =>
  ky.get(`${ELEVENLABS_BASE_URL}/v2/voices`, {
    headers: { "xi-api-key": apiKey },
    retry: 0,
    searchParams: { include_total_count: false, page_size: 1 },
    timeout: VERIFY_TIMEOUT_MS,
  })

/**
 * Checks a key by the HTTP status of the voice search call
 * (`GET /v2/voices?page_size=1`), which spends no credits: 200 is valid, 401
 * and 403 are invalid, anything else is inconclusive (a 429 is asked once more
 * first). Generates no speech.
 */
export const verifyElevenLabsApiKey = async (
  apiKey: string,
): Promise<ElevenLabsKeyValidation> => {
  try {
    try {
      await listOneVoice(apiKey)
    } catch (err) {
      if (
        !(
          err instanceof HTTPError &&
          err.response.status === RATE_LIMITED_STATUS
        )
      ) {
        throw err
      }
      await new Promise((resolve) =>
        globalThis.setTimeout(resolve, RETRY_AFTER_RATE_LIMIT_MS),
      )
      await listOneVoice(apiKey)
    }
    return "valid"
  } catch (err) {
    if (
      err instanceof HTTPError &&
      REJECTED_STATUSES.includes(err.response.status)
    ) {
      return "invalid"
    }
    logger.warn(
      { err: toLogSafeError(err) },
      "ElevenLabs API key verification was inconclusive",
    )
    return "unknown"
  }
}
