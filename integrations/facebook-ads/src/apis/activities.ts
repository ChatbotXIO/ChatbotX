import { z } from "zod"
import { DEFAULT_API_VERSION } from "../constants"
import { GraphReadStoppedError, rescue } from "../exception"
import type { BoundedPages } from "../lib/graph-pagination"
import {
  facebookAdsGraphClient,
  type GraphAttemptControl,
} from "../lib/http-client"

// ---------------------------------------------------------------------------
// What happened in an ad account, as Meta reports it: `GET /act_<id>/activities`
// (Ad Account Activities, AdActivity nodes). Official reference read
// 2026-12-27:
// - Fields: actor_id, actor_name, application_id, application_name,
//   date_time_in_timezone, event_time, event_type, extra_data, object_id,
//   object_name, object_type, translated_event_type. No event id exists.
// - "Returns one week's data by default" (AdActivity page). The edge page
//   lists no parameter; Meta's own SDK (`AdAccount.get_activities`, generated
//   from its schema) lists `since`, `until`, `after`, `limit`, `oid` (one
//   object), `uid`, `category`, `data_source`, `add_children`, `business_id`
//   and `extra_oids`. The order of the rows and the retention beyond a week
//   are not documented (docs only, not checked on a real account), so the
//   caller filters by `event_time` itself and never assumes an order.
// - Errors: 200 permissions, 613 / 80004 rate limits, 190 token.
// `extra_data` (JSON that can name people and targeting) is never kept.
// ---------------------------------------------------------------------------

const MAX_TEXT_LENGTH = 300
/** Rows a page asks for; a read of `maxRows` costs about `maxRows / this` requests. */
export const ACTIVITIES_PAGE_LIMIT = 100
const MAX_ACTIVITY_PAGES = 20

const text = z
  .string()
  .optional()
  .catch(undefined)
  .transform((value) => (value ? value.slice(0, MAX_TEXT_LENGTH) : null))

const activitySchema = z
  .object({
    event_time: z.string(),
    event_type: text,
    object_id: z.union([z.string(), z.number()]).optional().catch(undefined),
    object_name: text,
    object_type: text,
    actor_id: z.union([z.string(), z.number()]).optional().catch(undefined),
    actor_name: text,
    application_name: text,
    // Only to tell two events of one second apart (hashed by the caller): never returned.
    extra_data: z.string().optional().catch(undefined),
  })
  .transform((item) => ({
    eventTime: item.event_time,
    eventType: item.event_type,
    objectId: item.object_id === undefined ? null : String(item.object_id),
    objectName: item.object_name,
    objectType: item.object_type,
    actorId: item.actor_id === undefined ? null : String(item.actor_id),
    actorName: item.actor_name,
    applicationName: item.application_name,
    rawExtraData: item.extra_data ?? "",
  }))

export type MetaAccountActivity = z.output<typeof activitySchema>

type ActivityPage = {
  data?: unknown[]
  paging?: { cursors?: { after?: string }; next?: string }
}

/**
 * Follows `paging.cursors.after`. Unlike the shared page reader, a `next` link
 * with no `after` cursor (a time-based continuation this code cannot follow)
 * is a CUT list, never a finished one.
 */
async function fetchActivityPages(
  endpoint: string,
  searchParams: Record<string, string>,
  bounds: {
    maxRows: number
    shouldStop: (() => Promise<boolean>) | undefined
    attempts: GraphAttemptControl | undefined
  },
): Promise<BoundedPages<unknown>> {
  const rows: unknown[] = []
  let after: string | undefined
  for (let page = 0; page < MAX_ACTIVITY_PAGES; page++) {
    if (await bounds.shouldStop?.()) {
      throw new GraphReadStoppedError()
    }
    const res = await facebookAdsGraphClient.get<ActivityPage>(endpoint, {
      searchParams: after ? { ...searchParams, after } : searchParams,
      retryRateLimited: bounds.shouldStop === undefined,
      ...(bounds.attempts ? { attempts: bounds.attempts } : {}),
    })
    rows.push(...(res.data ?? []))
    // Every row read is returned: the rows past the bound are the evidence of the order the caller must check.
    if (rows.length > bounds.maxRows) {
      return { data: rows, truncated: true }
    }
    if (!res.paging?.next) {
      return { data: rows, truncated: false }
    }
    after = res.paging.cursors?.after
    if (!after) {
      return { data: rows, truncated: true }
    }
  }
  return { data: rows, truncated: true }
}

/** Activities of the account in `[since, until)`; a row that does not parse is dropped, never a failed read. */
export function getAccountActivities(input: {
  accessToken: string
  adAccountId: string
  since: Date
  until: Date
  /** Only this object's activities (`oid`). */
  objectId?: string
  maxRows: number
  shouldStop?: () => Promise<boolean>
  /** Every physical attempt is announced first and may be refused by throwing. */
  attempts?: GraphAttemptControl
}): Promise<BoundedPages<MetaAccountActivity>> {
  const { accessToken, adAccountId, since, until, maxRows, shouldStop } = input
  const endpoint = `${DEFAULT_API_VERSION}/${adAccountId}/activities`
  return rescue(endpoint, async () => {
    const { data, truncated } = await fetchActivityPages(
      endpoint,
      {
        access_token: accessToken,
        since: String(Math.floor(since.getTime() / 1000)),
        until: String(Math.floor(until.getTime() / 1000)),
        limit: String(ACTIVITIES_PAGE_LIMIT),
        ...(input.objectId === undefined ? {} : { oid: input.objectId }),
      },
      { maxRows, shouldStop, attempts: input.attempts },
    )
    return {
      data: data.flatMap((item) => {
        const parsed = activitySchema.safeParse(item)
        return parsed.success ? [parsed.data] : []
      }),
      truncated,
    }
  })
}
