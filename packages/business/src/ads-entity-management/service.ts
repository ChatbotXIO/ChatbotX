import { distributedStore } from "@chatbotx.io/redis"
import {
  type AdsStatusWriteRow,
  adsAdapterOf,
} from "../ads-analytics/network-adapter"
import { auditService } from "../audit/service"
import { logger } from "../logger"
import { notSupported } from "./refusal"
import {
  type EntityStatusCode,
  type GetEntityRecommendationsInput,
  type GetEntityRecommendationsOutput,
  getEntityRecommendationsInputSchema,
  type UpdateEntityStatusInput,
  type UpdateEntityStatusOutput,
  updateEntityStatusInputSchema,
} from "./schema"
import { rejectedRow } from "./status-rows"

type WorkspaceInput<T> = T & { workspaceId: string }

/**
 * Who acts. A builder call names its member and is audited as `builder`; a
 * token call (public API, CLI, MCP) is attributed through the token
 * middleware's audit context, whose source names the token (`api-token:<id>`,
 * `mcp-oauth:<client>`, …).
 */
export type AdsEntityActor =
  | { via: "builder"; userId: string }
  | { via: "token" }

const BUILDER_AUDIT_SOURCE = "builder"

/**
 * Calls of `ads.updateEntityStatus` one workspace may make per clock minute
 * (each up to 50 objects): enough for a person or an agent working through a
 * report, well under Meta's account limits, TikTok's per-endpoint limits and Google's daily operations
 * (each Google object changed is also counted in the project's daily budget). A call past it changes nothing:
 * every id is refused with `throttled` and the seconds left in the minute.
 */
export const ENTITY_STATUS_CALLS_PER_MINUTE = 20
const MINUTE_MS = 60_000

/**
 * Counts the call; the seconds to wait when the workspace is past its limit,
 * else null. A Redis failure lets the call through: each write still takes
 * its object's slot, which fails closed.
 */
async function statusRateLimitWait(
  workspaceId: string,
): Promise<number | null> {
  const now = Date.now()
  const minute = Math.floor(now / MINUTE_MS)
  try {
    const calls = await distributedStore.incrWithWindow(
      `ads:entity-status-rate:${workspaceId}:${minute}`,
      MINUTE_MS / 1000,
    )
    return calls > ENTITY_STATUS_CALLS_PER_MINUTE
      ? Math.max(1, Math.ceil(((minute + 1) * MINUTE_MS - now) / 1000))
      : null
  } catch (err) {
    logger.warn({ err, workspaceId }, "Ads status rate limit unavailable")
    return null
  }
}

const refusedRow = (
  id: string,
  code: EntityStatusCode,
  retryAfterSeconds?: number,
): AdsStatusWriteRow => rejectedRow(id, null, { code, retryAfterSeconds })

const describeRow = (
  input: WorkspaceInput<UpdateEntityStatusInput>,
  row: AdsStatusWriteRow,
): string =>
  JSON.stringify({
    network: input.network,
    level: input.level,
    id: row.id,
    adAccountId: row.adAccountId,
    requested: input.status,
    outcome: row.outcome,
    code: row.code ?? null,
    before: row.before,
    after: {
      configuredStatus: row.configuredStatus,
      effectiveStatus: row.effectiveStatus,
    },
  })

/** One audit entry per row; a row whose entry could not be queued is logged at error (a change to live ads with no trail). */
async function auditRows(
  input: WorkspaceInput<UpdateEntityStatusInput>,
  actor: AdsEntityActor,
  rows: readonly AdsStatusWriteRow[],
): Promise<void> {
  await Promise.all(
    rows.map(async (row) => {
      const queued = await auditService.record({
        action: "update",
        detail: `ads entity status: ${describeRow(input, row)}`,
        workspaceId: input.workspaceId,
        ...(actor.via === "builder"
          ? { userId: actor.userId, source: BUILDER_AUDIT_SOURCE }
          : {}),
      })
      if (!queued) {
        logger.error(
          {
            workspaceId: input.workspaceId,
            network: input.network,
            id: row.id,
            outcome: row.outcome,
          },
          "Ads status write: audit entry not queued",
        )
      }
    }),
  )
}

/**
 * `ads.updateEntityStatus` (public and builder): the network adapter's status
 * handler (Meta, Google and TikTok today), or every id refused with `notSupported`
 * where the network has none. One audit entry per object, with what was read
 * before and after, written as soon as its account is done; never a token or
 * a network answer. A call past the workspace's rate limit sends and audits
 * nothing.
 */
export async function updateAdsEntityStatus(
  raw: WorkspaceInput<UpdateEntityStatusInput>,
  actor: AdsEntityActor,
): Promise<UpdateEntityStatusOutput> {
  const { workspaceId, ...rest } = raw
  const input = { ...updateEntityStatusInputSchema.parse(rest), workspaceId }
  const toResults = (rows: readonly AdsStatusWriteRow[]) => ({
    results: rows.map(({ before: _before, ...result }) => result),
  })
  const wait = await statusRateLimitWait(workspaceId)
  if (wait !== null) {
    return toResults(input.ids.map((id) => refusedRow(id, "throttled", wait)))
  }
  const writer = adsAdapterOf(input.network)?.updateEntityStatus
  if (!writer) {
    const rows = input.ids.map((id) => refusedRow(id, "notSupported"))
    await auditRows(input, actor, rows)
    return toResults(rows)
  }
  return toResults(await writer(input, (rows) => auditRows(input, actor, rows)))
}

/** `ads.getEntityRecommendations`: the network's own advice for the objects, where its adapter reads it. */
export async function getAdsEntityRecommendations(
  raw: WorkspaceInput<GetEntityRecommendationsInput>,
): Promise<GetEntityRecommendationsOutput> {
  const { workspaceId, ...rest } = raw
  const input = {
    ...getEntityRecommendationsInputSchema.parse(rest),
    workspaceId,
  }
  const reader = adsAdapterOf(input.network)?.readRecommendations
  if (!reader) {
    return {
      results: input.ids.map(notSupported),
    }
  }
  return { results: await reader(input) }
}
