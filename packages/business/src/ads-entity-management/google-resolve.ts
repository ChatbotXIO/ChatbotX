import { isGoogleAdsEntityId } from "@chatbotx.io/integration-google-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import { GOOGLE_LEVEL_OF } from "../ads-analytics/google-network-rows"
import {
  type GoogleCall,
  type GoogleReadOutcome,
  googleReadTokenOf,
  googleReportingIntegrationOf,
  readGoogleLevelEntities,
} from "../ads-analytics/google-reporting-access"
import { mutationGenerationOf } from "../ads-analytics/mutation-generation"
import { logger } from "../logger"
import { getOrRevalidate } from "../swr-cache"
import { ReadFailureError } from "./read-failure"
import { codeOfReportFailure, type RefusedCode } from "./refusal"

/** The level inventory lives as long as Meta's (10 minutes), keyed by the account's mutation generation. */
const INVENTORY_TTL_SECONDS = 10 * 60

/**
 * The ids of the connected account's entities at the level (not removed),
 * cached 10 minutes under the account's mutation generation; on a miss one
 * counted request. An id listed here belongs to this account at this level.
 */
async function readInventoryIds(
  call: GoogleCall,
  level: AdsLevel,
): Promise<GoogleReadOutcome<string[]>> {
  const { customerId } = call.integration
  const generation = await mutationGenerationOf("google", customerId)
  try {
    const ids = await getOrRevalidate<string[]>({
      key: `ads:google:inventory:${level}:${call.workspaceId}:${customerId}:g${generation}`,
      ttlSeconds: INVENTORY_TTL_SECONDS,
      staleAfterSeconds: INVENTORY_TTL_SECONDS,
      fetch: async () => {
        const read = await readGoogleLevelEntities(call, GOOGLE_LEVEL_OF[level])
        if ("failure" in read) {
          throw new ReadFailureError(read.failure)
        }
        return read.value.map((entity) => entity.id)
      },
    })
    return { value: ids }
  } catch (err) {
    if (err instanceof ReadFailureError) {
      return { failure: err.failure }
    }
    logger.warn({ err, level }, "Google Ads inventory unreadable")
    return { failure: { state: "unavailable", reason: "providerUnavailable" } }
  }
}

export type GoogleResolution = {
  /** Every id that was refused, with why; nothing was sent for them. */
  refused: Map<string, RefusedCode>
  /** The ids proven to be the account's at the level, in the request's order. */
  owned: string[]
  /** The connected account and the credential to reach it; null when nothing is owned. */
  call: GoogleCall | null
}

const refuseAll = (
  refused: Map<string, RefusedCode>,
  ids: readonly string[],
  code: RefusedCode,
): GoogleResolution => {
  for (const id of ids) {
    refused.set(id, code)
  }
  return { refused, owned: [], call: null }
}

/**
 * Each id resolved to the workspace's ONE connected Google Ads account and to
 * the level, from that account's inventory at the level. The caller names no
 * account, and no id is read on its own to learn its owner. A malformed id is
 * refused before anything is read; an id missing from the inventory is
 * `notFound` (the inventory is complete: more rows than the bound fail the
 * read, and then every id is `inventoryUnavailable`). Nothing is written here.
 */
export async function resolveGoogleEntities(input: {
  workspaceId: string
  level: AdsLevel
  ids: readonly string[]
}): Promise<GoogleResolution> {
  const googleLevel = GOOGLE_LEVEL_OF[input.level]
  const refused = new Map<string, RefusedCode>()
  const valid: string[] = []
  for (const id of input.ids) {
    if (isGoogleAdsEntityId(googleLevel, id)) {
      valid.push(id)
    } else {
      refused.set(id, { code: "invalidId" })
    }
  }
  if (valid.length === 0) {
    return { refused, owned: [], call: null }
  }
  const opened = await googleReportingIntegrationOf(input.workspaceId)
  if ("failure" in opened) {
    return refuseAll(refused, valid, codeOfReportFailure(opened.failure))
  }
  const token = await googleReadTokenOf(input.workspaceId)
  if ("failure" in token) {
    return refuseAll(refused, valid, codeOfReportFailure(token.failure))
  }
  const call: GoogleCall = {
    workspaceId: input.workspaceId,
    integration: opened.integration,
    token: token.token,
  }
  const inventory = await readInventoryIds(call, input.level)
  if ("failure" in inventory) {
    const failure = codeOfReportFailure(inventory.failure)
    return refuseAll(
      refused,
      valid,
      failure.code === "providerUnavailable"
        ? { code: "inventoryUnavailable" }
        : failure,
    )
  }
  const listed = new Set(inventory.value)
  const owned = valid.filter((id) => listed.has(id))
  for (const id of valid) {
    if (!listed.has(id)) {
      refused.set(id, { code: "notFound" })
    }
  }
  return { refused, owned, call: owned.length > 0 ? call : null }
}
