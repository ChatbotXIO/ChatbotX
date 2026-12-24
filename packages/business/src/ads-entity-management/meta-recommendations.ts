import type { MetaRecommendation } from "@chatbotx.io/integration-facebook-ads"
import { readRecommendations } from "../ads-analytics/ad-performance-report-reads"
import type { AdsRecommendationReader } from "../ads-analytics/network-adapter"
import {
  byAccount,
  codeOfReadFailure,
  resolveMetaEntities,
} from "./meta-resolve"
import type {
  EntityRecommendation,
  EntityRecommendationsResult,
} from "./schema"

/**
 * Meta's links go to Ads Manager: only these hosts are shown. Facebook's
 * redirect hosts (`l.`, `lm.facebook.com`) would forward anywhere, so no other
 * subdomain is allowed.
 */
const ALLOWED_HOSTS: ReadonlySet<string> = new Set([
  "www.facebook.com",
  "business.facebook.com",
  "adsmanager.facebook.com",
])

/** The link when it is an https address on an allowed Facebook host, else null (never rendered). */
export function safeNetworkUrl(raw: string | null): string | null {
  if (!raw) {
    return null
  }
  try {
    const url = new URL(raw)
    return url.protocol === "https:" &&
      url.username === "" &&
      url.password === "" &&
      ALLOWED_HOSTS.has(url.hostname)
      ? url.toString()
      : null
  } catch {
    return null
  }
}

const toAdvice = (item: MetaRecommendation): EntityRecommendation => ({
  type: item.type,
  body: item.body,
  liftEstimate: item.liftEstimate,
  url: safeNetworkUrl(item.url),
  objectIds: item.objectIds,
})

/**
 * `ads.getEntityRecommendations` for Meta: each id resolved to the
 * workspace's own account at the level (as for a status change), then the
 * account's advice (`/act_<id>/recommendations`, cached 10 minutes) narrowed
 * to the items naming that id. Only what Meta sent; nothing is applied.
 */
export const readMetaRecommendations: AdsRecommendationReader = async (
  input,
) => {
  const resolution = await resolveMetaEntities(input)
  const results = new Map<string, EntityRecommendationsResult>()
  for (const [id, code] of resolution.refused) {
    results.set(id, {
      id,
      adAccountId: null,
      state: "rejected",
      code,
      recommendations: [],
    })
  }
  for (const group of byAccount(resolution)) {
    const read = await readRecommendations(group.scope)
    for (const id of group.ids) {
      results.set(
        id,
        read.status === "ok"
          ? {
              id,
              adAccountId: group.account.id,
              state: "ready",
              recommendations: read.value.data
                .filter((item) => item.objectIds.includes(id))
                .map(toAdvice),
            }
          : {
              id,
              adAccountId: group.account.id,
              state: "unavailable",
              code: codeOfReadFailure(read).code,
              recommendations: [],
            },
      )
    }
  }
  return input.ids.map(
    (id) =>
      results.get(id) ?? {
        id,
        adAccountId: null,
        state: "unavailable",
        code: "providerUnavailable",
        recommendations: [],
      },
  )
}
