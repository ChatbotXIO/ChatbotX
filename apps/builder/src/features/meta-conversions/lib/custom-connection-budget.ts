import { MetaConversionsRequestError } from "@chatbotx.io/business"
import { checkApiRateLimit } from "@/lib/rate-limit/api-rate-limit"

// A guess costs a Graph request and a wrong token is the only way to probe a
// dataset, so the budget is tight: 5 attempts a minute per workspace, shared by
// the browser form and the API.
const CUSTOM_CONNECTION_ATTEMPTS = 5
const CUSTOM_CONNECTION_WINDOW_SECONDS = 60

/**
 * Spends one attempt of the workspace's custom-connection budget; refuses with
 * `rateLimited` (and `Retry-After` when the response headers are given) when it
 * is used up. Passed to `connectCustomCapiFor`, which calls it before anything
 * reaches Meta.
 */
export const customConnectionBudget =
  (workspaceId: string, resHeaders?: Headers) => async (): Promise<void> => {
    const { limited, retryAfter } = await checkApiRateLimit({
      scope: "capi-custom-connection-rate-limit",
      key: workspaceId,
      limit: CUSTOM_CONNECTION_ATTEMPTS,
      windowSeconds: CUSTOM_CONNECTION_WINDOW_SECONDS,
    })
    if (limited) {
      resHeaders?.set("Retry-After", String(retryAfter))
      throw new MetaConversionsRequestError("rateLimited")
    }
  }
