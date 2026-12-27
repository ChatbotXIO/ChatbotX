import { advertisingInventoryRepository } from "@chatbotx.io/database/repositories"
import { integration as integrationGoogleAds } from "@chatbotx.io/integration-google-ads"
import type { AdsLevel } from "../ads-analytics/ad-performance-report-schema"
import {
  chargedGoogleRead,
  type GoogleCall,
  googleActionContextOf,
  googleReadTokenOf,
  googleReportingIntegrationOf,
} from "../ads-analytics/google-reporting-access"
import { codeOfReportFailure } from "../ads-entity-management/refusal"
import { stripNonDigits } from "../ads-sync/adapters/google"
import { ChatbotXException } from "../errors"
import { logger } from "../logger"
import { googleEventOf, googleLocalWindowOf } from "./events"
import {
  isOnlyInSecondOf,
  NETWORK_READ_CAP,
  type NetworkRead,
  unavailable,
} from "./network-read"

const isKnownTimeZone = (timeZone: string | null): timeZone is string => {
  if (!timeZone) {
    return false
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone })
    return true
  } catch {
    return false
  }
}

/** The account's time zone: the inventory's, else one counted read of the customer. Google filters and stamps in it. */
async function accountTimeZoneOf(
  call: GoogleCall,
): Promise<{ timeZone: string } | NetworkRead> {
  const customerId = stripNonDigits(call.integration.customerId)
  const accounts = await advertisingInventoryRepository.listAccounts({
    workspaceId: call.workspaceId,
  })
  const stored = accounts.find(
    (account) =>
      account.network === "google" &&
      stripNonDigits(account.accountKey) === customerId,
  )?.timezone
  if (isKnownTimeZone(stored ?? null)) {
    return { timeZone: stored as string }
  }
  const summary = await chargedGoogleRead({
    ...call,
    read: async () =>
      integrationGoogleAds.runAction("getCustomerSummary", {
        ctx: await googleActionContextOf(call),
        props: {
          developerToken: call.token.developerToken,
          customerId: call.integration.customerId,
        },
      }),
  })
  if ("failure" in summary) {
    const { code, retryAfterSeconds } = codeOfReportFailure(summary.failure)
    return unavailable(code, retryAfterSeconds)
  }
  const timeZone = summary.value?.timeZone ?? null
  return isKnownTimeZone(timeZone)
    ? { timeZone }
    : unavailable("providerUnavailable")
}

/** The only filters Google allows on the resource: one campaign or one ad group. */
function narrowingOf(
  customerId: string,
  input: { level: AdsLevel | undefined; objectId: string | undefined },
): { campaignResourceName?: string; adGroupResourceName?: string } {
  if (input.objectId === undefined) {
    return {}
  }
  if (input.level === "campaign") {
    return {
      campaignResourceName: `customers/${customerId}/campaigns/${input.objectId}`,
    }
  }
  return input.level === "adSet"
    ? {
        adGroupResourceName: `customers/${customerId}/adGroups/${input.objectId}`,
      }
    : {}
}

/**
 * The connected account's `change_event` rows in `[from, to)`, newest first,
 * through the one counted request every Google read is (the project's daily
 * operations; refused at the cap without calling Google). The window is asked
 * in the account's own wall clock and read back in it. The query is narrowed
 * to a campaign or ad group when the caller asks for one (the only filters
 * Google allows on the resource); other filters are applied here, after the
 * bound, and the bound still decides what is complete. Docs only, not checked
 * on a real account.
 */
export async function readGoogleNetworkEvents(input: {
  workspaceId: string
  adAccountId: string | undefined
  from: Date
  to: Date
  level: AdsLevel | undefined
  objectId: string | undefined
}): Promise<NetworkRead> {
  const { workspaceId } = input
  try {
    const opened = await googleReportingIntegrationOf(workspaceId)
    if ("failure" in opened) {
      const { code } = codeOfReportFailure(opened.failure)
      return unavailable(code)
    }
    const token = await googleReadTokenOf(workspaceId)
    if ("failure" in token) {
      const { code } = codeOfReportFailure(token.failure)
      return unavailable(code)
    }
    const call: GoogleCall = {
      workspaceId,
      integration: opened.integration,
      token: token.token,
    }
    const customerId = stripNonDigits(call.integration.customerId)
    if (
      input.adAccountId !== undefined &&
      stripNonDigits(input.adAccountId) !== customerId
    ) {
      throw new ChatbotXException(
        "The ad account is not one of the workspace's accounts",
        "adAccountNotFound",
        404,
      )
    }
    const zone = await accountTimeZoneOf(call)
    if (!("timeZone" in zone)) {
      return zone
    }
    const localWindow = googleLocalWindowOf(
      { from: input.from, to: input.to },
      zone.timeZone,
    )
    if (!localWindow) {
      return unavailable("providerUnavailable")
    }
    const narrowed = narrowingOf(customerId, input)
    const read = await chargedGoogleRead({
      ...call,
      read: async () =>
        integrationGoogleAds.runAction("getChangeEvents", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
            ...localWindow,
            limit: NETWORK_READ_CAP + 1,
            ...narrowed,
          },
        }),
    })
    if ("failure" in read) {
      const { code, retryAfterSeconds } = codeOfReportFailure(read.failure)
      return unavailable(code, retryAfterSeconds)
    }
    const truncated = read.value.length > NETWORK_READ_CAP
    const inWindow = read.value
      .slice(0, NETWORK_READ_CAP)
      .flatMap(
        (row) => googleEventOf(customerId, zone.timeZone, row)?.event ?? [],
      )
      .filter((event) => {
        const at = Date.parse(event.occurredAt)
        return at >= input.from.getTime() && at < input.to.getTime()
      })
    const events = inWindow.filter(
      (event) =>
        (input.level === undefined || event.level === input.level) &&
        (input.objectId === undefined || event.objectId === input.objectId),
    )
    if (!truncated) {
      return { status: "ok", events, floorMs: null }
    }
    const windowTimes = inWindow.map((event) => Date.parse(event.occurredAt))
    if (windowTimes.length === 0) {
      // Everything read lies outside the window (the end of an account-local hour that repeats): no way to move on.
      return { status: "ok", events, floorMs: null, cannotContinue: true }
    }
    const floorMs = Math.min(...windowTimes)
    return {
      status: "ok",
      events,
      floorMs,
      isFloorSaturated: isOnlyInSecondOf(floorMs, windowTimes),
    }
  } catch (err) {
    if (err instanceof ChatbotXException) {
      throw err
    }
    logger.warn({ err, workspaceId }, "Google Ads change history unreadable")
    return unavailable("providerUnavailable")
  }
}
