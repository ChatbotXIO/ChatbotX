import type { IntegrationTiktokAdsModel } from "@chatbotx.io/database/types"
import {
  classifyTiktokAdsFailure,
  TiktokAdsException,
  TiktokAdsTransportError,
  type TiktokListPage,
} from "@chatbotx.io/integration-tiktok-ads"
import { adsSettingsService } from "../ads-settings/service"
import { integrationTiktokAdsService } from "../integration-tiktok-ads/service"
import { logger } from "../logger"
import type { AdPerformanceReportFailure } from "./ad-performance-report-schema"
import {
  chargeTiktokRequest,
  openTiktokThrottleGate,
  type TiktokRequestTarget,
} from "./tiktok-read-quota"

/**
 * The gate every TikTok Ads report read goes through: the workspace's
 * connection and decrypted token, then each request counted
 * (`tiktok-read-quota.ts`) before it is sent, and TikTok's answer mapped to
 * the report's failure. Report reads only need the advertiser's
 * `Access-Token` (Run a synchronous report v1.3); the platform credential
 * names the app whose rate limits the request counts against. The token is
 * never logged.
 */

type Failure = AdPerformanceReportFailure
export type TiktokReadOutcome<T> = { value: T } | { failure: Failure }

export type TiktokReportingAccess = {
  integration: IntegrationTiktokAdsModel
  accessToken: string
  appId: string
}

/** The connection to report on and the app it reads through, or why there is none. */
export async function tiktokReportingAccessOf(
  workspaceId: string,
): Promise<{ access: TiktokReportingAccess } | { failure: Failure }> {
  const read =
    await integrationTiktokAdsService.readReportingAccess(workspaceId)
  switch (read.kind) {
    case "notConnected":
      return { failure: { state: "notConnected" } }
    case "unreadable":
      return { failure: { state: "reconnectRequired" } }
    case "credentialMissing":
      logger.warn(
        { workspaceId },
        "TikTok Ads credential is missing for a TikTok Ads report",
      )
      return {
        failure: { state: "unavailable", reason: "providerUnavailable" },
      }
    default: {
      // The workspace's chosen advertisers only: every report read, status
      // write and advice read goes through this connection, so an advertiser
      // left out is never listed, read or written.
      const { tiktok: selected } =
        await adsSettingsService.getAdAccountSelection(workspaceId)
      const chosen = selected ? new Set(selected) : null
      return {
        access: {
          integration: chosen
            ? {
                ...read.row,
                advertisers: read.row.advertisers.filter((advertiser) =>
                  chosen.has(advertiser.advertiserId),
                ),
              }
            : read.row,
          accessToken: read.accessToken,
          appId: read.appId,
        },
      }
    }
  }
}

/**
 * What a failed TikTok read means for the report. Throttle answers open the
 * gate first. An answer we do not plan for (a parameter error, a TikTok
 * system error) is logged with its code and request id and is temporary.
 */
export async function failureOfTiktokRead(
  target: TiktokRequestTarget,
  error: unknown,
): Promise<Failure> {
  const kind = classifyTiktokAdsFailure(error)
  switch (kind) {
    case "appThrottled":
    case "advertiserThrottled": {
      const retryAfterSeconds = await openTiktokThrottleGate(target, kind)
      return {
        state: "unavailable",
        reason: kind === "appThrottled" ? "appThrottled" : "accountThrottled",
        ...(retryAfterSeconds === null ? {} : { retryAfterSeconds }),
      }
    }
    case "tokenInvalid":
      return { state: "reconnectRequired" }
    case "advertiserDenied":
      return { state: "adAccountNotFound" }
    default:
      break
  }
  if (error instanceof TiktokAdsException) {
    logger.warn(
      {
        code: error.code,
        requestId: error.requestId,
        endpoint: target.endpoint,
        advertiserId: target.advertiserId,
      },
      "TikTok Ads report read failed",
    )
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  if (error instanceof TiktokAdsTransportError) {
    logger.warn(
      { status: error.status, endpoint: target.endpoint },
      "TikTok Ads report read failed",
    )
    return { state: "unavailable", reason: "providerUnavailable" }
  }
  throw error
}

/** ONE TikTok request, counted first: refused at a gate or a full minute without calling TikTok. */
export async function chargedTiktokRead<T>(input: {
  access: TiktokReportingAccess
  advertiserId: string
  endpoint: string
  read: (accessToken: string) => Promise<T>
}): Promise<TiktokReadOutcome<T>> {
  const target = {
    appId: input.access.appId,
    advertiserId: input.advertiserId,
    endpoint: input.endpoint,
  }
  const charge = await chargeTiktokRequest(target)
  if (!charge.allowed) {
    return {
      failure: {
        state: "unavailable",
        reason: charge.reason,
        retryAfterSeconds: charge.retryAfterSeconds,
      },
    }
  }
  try {
    return { value: await input.read(input.access.accessToken) }
  } catch (err) {
    return { failure: await failureOfTiktokRead(target, err) }
  }
}

/** More list or report pages than this (1,000 rows each) is `tooManyAds`, never a cut list. */
export const MAX_PAGES = 50

export const TOO_MANY_ADS: Failure = { state: "tooLarge", reason: "tooManyAds" }

export type TiktokCall = { access: TiktokReportingAccess; advertiserId: string }

/** Every page of a list, each counted; more than `MAX_PAGES` is `tooManyAds`. */
export async function readAllTiktokPages<T>(
  call: TiktokCall,
  endpoint: string,
  readPage: (accessToken: string, page: number) => Promise<TiktokListPage<T>>,
): Promise<TiktokReadOutcome<T[]>> {
  const items: T[] = []
  for (let page = 1; ; page += 1) {
    if (page > MAX_PAGES) {
      return { failure: TOO_MANY_ADS }
    }
    const read = await chargedTiktokRead({
      ...call,
      endpoint,
      read: (token) => readPage(token, page),
    })
    if ("failure" in read) {
      return read
    }
    items.push(...read.value.items)
    if (page >= read.value.totalPage) {
      return { value: items }
    }
  }
}
