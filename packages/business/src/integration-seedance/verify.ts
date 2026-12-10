import { toLogSafeError } from "@chatbotx.io/logger"
import { SEEDANCE_BASE_URL } from "@chatbotx.io/utils/video-models"
import ky, { HTTPError } from "ky"
import { logger } from "../logger"

const VERIFY_TIMEOUT_MS = 10_000
const REJECTED_STATUSES = [401, 403]

export type SeedanceKeyValidation = "valid" | "invalid" | "unknown"

/**
 * The list-tasks call is limited to about one request per second (not stated
 * in the docs we hold; seen in practice), so a 429 is retried once after a
 * little over a second.
 */
const RETRY_AFTER_RATE_LIMIT_MS = 1100
const RATE_LIMITED_STATUS = 429

const listTasks = (apiKey: string) =>
  ky.get(`${SEEDANCE_BASE_URL}/contents/generations/tasks`, {
    headers: { Authorization: `Bearer ${apiKey}` },
    retry: 0,
    searchParams: { page_size: 1 },
    timeout: VERIFY_TIMEOUT_MS,
  })

/**
 * Checks a key by the HTTP status of the free "list tasks" call of the
 * official API (`GET /contents/generations/tasks`): 200 is valid, 401 and 403
 * are invalid, anything else is inconclusive (a 429 is asked once more first).
 * Starts no task, costs nothing.
 */
export const verifySeedanceApiKey = async (
  apiKey: string,
): Promise<SeedanceKeyValidation> => {
  try {
    try {
      await listTasks(apiKey)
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
      await listTasks(apiKey)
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
      "Seedance API key verification was inconclusive",
    )
    return "unknown"
  }
}
