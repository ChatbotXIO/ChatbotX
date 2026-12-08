import {
  assertApiNotRateLimited,
  checkApiRateLimit,
} from "@/lib/rate-limit/api-rate-limit"

// Each call sends up to 100 events to Meta (a test send: up to 10 requests), so
// the bucket is far tighter than the shared workspace-token one: 5 calls per
// 10-second window per workspace, about 3,000 events a minute.
const CONVERSION_EVENTS_SEND_LIMIT = 5

const conversionEventsSendBucket = (workspaceId: string) => ({
  scope: "conversion-events-send-rate-limit" as const,
  key: workspaceId,
  limit: CONVERSION_EVENTS_SEND_LIMIT,
})

/** The per-workspace limit of `conversionEvents.send`, dry runs and test sends included. */
export const assertConversionEventsSendNotRateLimited = (
  workspaceId: string,
  resHeaders?: Headers,
): Promise<void> =>
  assertApiNotRateLimited({
    ...conversionEventsSendBucket(workspaceId),
    resHeaders,
  })

/** The same limit as a yes/no, for the browser actions that answer it as data instead of throwing a 429. */
export const isConversionEventsSendRateLimited = async (
  workspaceId: string,
): Promise<boolean> =>
  (await checkApiRateLimit(conversionEventsSendBucket(workspaceId))).limited
