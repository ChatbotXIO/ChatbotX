import { workspaceRepository } from "@chatbotx.io/database/repositories"
import type { IntegrationGoogleAdsModel } from "@chatbotx.io/database/types"
import {
  type GoogleAdsAuthValue,
  hasRequiredScopes,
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
 * ONE Google Ads report request, counted first: refused at the cap without
 * calling Google. A counted request that Google refuses stays counted, as
 * Google counts it. A Google failure is the report's failure; an unknown
 * error is thrown.
 */
export async function chargedGoogleRead<T>(input: {
  workspaceId: string
  token: GoogleReadToken
  read: () => Promise<T>
}): Promise<GoogleReadOutcome<T>> {
  const quota = await chargeGoogleReadQuota({
    credentialId: input.token.credentialId,
    accessLevel: input.token.accessLevel,
    workspaceId: input.workspaceId,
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
