import { workspaceRepository } from "@chatbotx.io/database/repositories"
import type { IntegrationGoogleAdsModel } from "@chatbotx.io/database/types"
import {
  GOOGLE_ADS_LEVEL_ROW_LIMIT,
  type GoogleAdsAuthValue,
  type GoogleAdsEntity,
  type GoogleAdsReportLevel,
  hasRequiredScopes,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import {
  type DeveloperTokenResult,
  integrationGoogleAdsService,
} from "../integration-google-ads/service"
import { logger } from "../logger"
import type { AdPerformanceReportFailure } from "./ad-performance-report-schema"
import { failureOfGoogleRead } from "./google-read-failure"
import { chargeGoogleReadQuota } from "./google-read-quota"

/**
 * The gate every Google Ads report read goes through (`ads-access-first-plan.md`
 * R1): the connection is checked, then each request is counted against the
 * project's daily report budget BEFORE it is sent. Over the cap nothing is
 * sent and the read is `unavailable / appThrottled` (a stored copy is then
 * served stale). Conversion uploads (Data Manager and legacy) never come here:
 * they are not counted and never stopped by this budget.
 */

type Failure = AdPerformanceReportFailure
export type GoogleReadOutcome<T> = { value: T } | { failure: Failure }
export type GoogleReadToken = Extract<
  DeveloperTokenResult,
  { kind: "available" }
>

/** The connected account to report on, or why there is none. */
export async function googleReportingIntegrationOf(
  workspaceId: string,
): Promise<{ integration: IntegrationGoogleAdsModel } | { failure: Failure }> {
  const setup = await integrationGoogleAdsService.getSetup(workspaceId)
  if (!setup) {
    return { failure: { state: "notConnected" } }
  }
  if (
    setup.readiness === "needs_reauth" ||
    !hasRequiredScopes(setup.integration.auth as GoogleAdsAuthValue)
  ) {
    return { failure: { state: "reconnectRequired" } }
  }
  return { integration: setup.integration }
}

/** The platform credential the reads go out with: its developer token and its project's quota. */
export async function googleReadTokenOf(
  workspaceId: string,
): Promise<{ token: GoogleReadToken } | { failure: Failure }> {
  const token =
    await integrationGoogleAdsService.resolveDeveloperToken(workspaceId)
  if (token.kind === "credentialMissing") {
    logger.warn(
      { workspaceId },
      "Google Ads credential is missing for a Google Ads report",
    )
    return { failure: { state: "unavailable", reason: "providerUnavailable" } }
  }
  return { token }
}

/**
 * ONE Google Ads request, counted first (`operations`, default 1: a report
 * read is one, a status mutate one per object): refused at the cap without
 * calling Google. A counted request that Google refuses stays counted, as
 * Google counts it. A Google failure is the report's failure; an unknown
 * error is thrown.
 */
export async function chargedGoogleRead<T>(input: {
  workspaceId: string
  token: GoogleReadToken
  read: () => Promise<T>
  operations?: number
}): Promise<GoogleReadOutcome<T>> {
  const quota = await chargeGoogleReadQuota({
    credentialId: input.token.credentialId,
    accessLevel: input.token.accessLevel,
    workspaceId: input.workspaceId,
    ...(input.operations === undefined ? {} : { operations: input.operations }),
  })
  if (!quota.allowed) {
    return {
      failure: {
        state: "unavailable",
        reason: "appThrottled",
        retryAfterSeconds: quota.retryAfterSeconds,
      },
    }
  }
  try {
    return { value: await input.read() }
  } catch (err) {
    const failure = failureOfGoogleRead(err)
    if (!failure) {
      throw err
    }
    return { failure }
  }
}

/** The workspace's timezone: the account timezone stands in for it only when Google sent none. */
export async function workspaceTimezoneOf(
  workspaceId: string,
): Promise<string> {
  const [workspace] = await workspaceRepository.listTimezones([workspaceId])
  return workspace?.timezone ?? ""
}

// ── Requests every Google Ads feature shares ────────────────────────────────

export type GoogleCall = {
  workspaceId: string
  integration: IntegrationGoogleAdsModel
  token: GoogleReadToken
}

export const googleActionContextOf = (call: GoogleCall) =>
  integrationGoogleAdsService.buildActionContext(
    call.workspaceId,
    call.integration,
  )

const TOO_MANY_ROWS: Failure = { state: "tooLarge", reason: "tooManyAds" }

/** A read of more rows than the bound is `tooLarge` (the query asks for one more to see it). */
export const boundedGoogleRows = <T>(
  read: GoogleReadOutcome<T[]>,
): GoogleReadOutcome<T[]> =>
  "value" in read && read.value.length > GOOGLE_ADS_LEVEL_ROW_LIMIT
    ? { failure: TOO_MANY_ROWS }
    : read

/** The level's entities (not removed) of the connected account: one counted request; more than the bound is `tooLarge`. */
export async function readGoogleLevelEntities(
  call: GoogleCall,
  level: GoogleAdsReportLevel,
): Promise<GoogleReadOutcome<GoogleAdsEntity[]>> {
  return boundedGoogleRows(
    await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getLevelEntities", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            level,
          },
        }),
    }),
  )
}
