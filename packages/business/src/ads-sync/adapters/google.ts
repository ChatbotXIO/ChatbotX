import type {
  InventoryAdRow,
  InventoryAdSetRow,
  InventoryCampaignRow,
  InventoryEntityRow,
  InventoryUnreadFields,
} from "@chatbotx.io/database/repositories"
import {
  GOOGLE_ADS_LEVEL_ROW_LIMIT,
  type GoogleAdsInventoryEntity,
  type GoogleAdsReportLevel,
  integration as integrationGoogleAds,
} from "@chatbotx.io/integration-google-ads"
import { fromZonedTime } from "date-fns-tz"
import { failureOfGoogleRead } from "../../ads-analytics/google-read-failure"
import {
  GOOGLE_ACCELERATOR_SHARE_OF_CAP,
  getGoogleDailyCap,
  WORKSPACE_SHARE_OF_CREDENTIAL_CAP,
} from "../../ads-analytics/google-read-quota"
import {
  type GoogleCall,
  googleActionContextOf,
  googleReadTokenOf,
  googleReportingIntegrationOf,
} from "../../ads-analytics/google-reporting-access"
import { integrationGoogleAdsService } from "../../integration-google-ads/service"
import { admitBulkRead } from "../admission"
import {
  type BulkJobClass,
  countInventoryRunOperations,
  fairInventoryDailyBudget,
  sharedCapInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import { isAdsChangeFeedEnabled } from "../keys"
import {
  toDecimalString,
  toGoogleAccountStatus,
  toGoogleEntityStatus,
} from "../status-map"
import {
  type AdsInventoryAdapter,
  NOT_CONNECTED_READ,
  type ReadFailure,
  toReadFailure,
  toRefusedReadFailure,
} from "../types"

const MICROS_SCALE = 6

/** A customer id with or without dashes (`123-456-7890`). */
export const stripNonDigits = (customerId: string): string =>
  customerId.replaceAll(/\D/g, "")

/** A call plus the effective credential its admission is charged to. */
export type AdmittedGoogleCall = GoogleCall & { credentialId: string }

export type GoogleCallResult<T> = { value: T } | { failure: ReadFailure }

/**
 * ONE SearchStream, admitted first (one operation of the credential's daily
 * budget at the caller's class ceiling); the read itself is NOT charged again
 * by `chargedGoogleRead`. A counted request Google refuses stays counted.
 */
export async function sendAdmittedRequest<T>(
  call: AdmittedGoogleCall,
  jobClass: BulkJobClass,
  heartbeat: () => Promise<void>,
  read: () => Promise<T>,
): Promise<GoogleCallResult<T>> {
  await heartbeat()
  const admission = await admitBulkRead({
    workspaceId: call.workspaceId,
    jobClass,
    target: {
      network: "google",
      credentialId: call.credentialId,
      accessLevel: call.token.accessLevel,
    },
  })
  if (!admission.admitted) {
    return { failure: toRefusedReadFailure(admission) }
  }
  try {
    return { value: await read() }
  } catch (err) {
    const failure = failureOfGoogleRead(err)
    if (!failure) {
      throw err
    }
    return { failure: toReadFailure(failure) }
  }
}

export async function loadGoogleCall(
  workspaceId: string,
): Promise<{ call: GoogleCall } | { failure: ReadFailure }> {
  const integration = await googleReportingIntegrationOf(workspaceId)
  if ("failure" in integration) {
    return { failure: toReadFailure(integration.failure) }
  }
  const token = await googleReadTokenOf(workspaceId)
  if ("failure" in token) {
    return { failure: toReadFailure(token.failure) }
  }
  return {
    call: {
      workspaceId,
      integration: integration.integration,
      token: token.token,
    },
  }
}

const readInventoryLevel = (
  call: AdmittedGoogleCall,
  jobClass: BulkJobClass,
  heartbeat: () => Promise<void>,
  level: GoogleAdsReportLevel,
) =>
  sendAdmittedRequest(call, jobClass, heartbeat, async () =>
    integrationGoogleAds.runAction("getInventoryEntities", {
      ctx: await googleActionContextOf(call),
      props: {
        developerToken: call.token.developerToken,
        customerId: call.integration.customerId,
        level,
      },
    }),
  )

export function toEntityRow(
  entity: GoogleAdsInventoryEntity,
): InventoryEntityRow {
  return {
    key: entity.id,
    name: entity.name,
    configuredStatus: entity.status,
    effectiveStatus: entity.primaryStatus,
    status: toGoogleEntityStatus({
      status: entity.status,
      primaryStatus: entity.primaryStatus,
      approvalStatus: entity.approvalStatus,
      reviewStatus: entity.reviewStatus,
    }),
    providerStatus: entity.primaryStatus ?? entity.status,
    statusReasons: entity.primaryStatusReasons,
    reviewStatus: entity.approvalStatus,
    dailyBudget: null,
    lifetimeBudget: null,
    spendCap: null,
    budgetCurrency: null,
    startAt: null,
    endAt: null,
  }
}

const GOOGLE_CUSTOMER_TIME_PATTERN = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/

/**
 * A campaign `start_date_time` / `end_date_time` ("yyyy-MM-dd HH:mm:ss" in the
 * customer's time zone, Campaign reference v25) as an instant. An absent value, an
 * unexpected format or an unknown time zone is null, never a guess.
 */
export function parseGoogleCustomerTime(
  value: string | null,
  timezone: string | null,
): Date | null {
  if (!(value && timezone && GOOGLE_CUSTOMER_TIME_PATTERN.test(value))) {
    return null
  }
  try {
    const instant = fromZonedTime(value.replace(" ", "T"), timezone)
    return Number.isNaN(instant.getTime()) ? null : instant
  } catch {
    return null
  }
}

/** An ad group as an ad set row: Google's reader does not read bidding (`GOOGLE_UNREAD_INVENTORY_FIELDS`). */
export const toAdSetRow = (
  entity: GoogleAdsInventoryEntity,
): InventoryAdSetRow => ({
  ...toEntityRow(entity),
  campaignKey: entity.campaignId,
  bidStrategy: null,
  bidAmount: null,
})

/** What Google's inventory reader does not read: a full pass and a targeted re-read both keep these as stored. */
export const GOOGLE_UNREAD_INVENTORY_FIELDS = {
  campaign: ["spendCap", "bidStrategy"],
  adSet: ["bidStrategy", "bidAmount"],
} as const satisfies InventoryUnreadFields

export function toCampaignRow(
  entity: GoogleAdsInventoryEntity,
  currency: string | null,
  timezone: string | null,
): InventoryCampaignRow {
  const budget = entity.budget
  const period = budget?.period ?? "DAILY"
  const dailyBudget =
    budget?.amountMicros != null && period === "DAILY"
      ? toDecimalString(budget.amountMicros, MICROS_SCALE)
      : null
  const lifetimeBudget =
    budget?.totalAmountMicros != null && period !== "DAILY"
      ? toDecimalString(budget.totalAmountMicros, MICROS_SCALE)
      : null
  return {
    ...toEntityRow(entity),
    dailyBudget,
    lifetimeBudget,
    budgetCurrency: currency,
    startAt: parseGoogleCustomerTime(entity.startDateTime, timezone),
    endAt: parseGoogleCustomerTime(entity.endDateTime, timezone),
    objective: entity.channelType,
    bidStrategy: null,
    budgetKey: budget?.id ?? null,
    isBudgetShared: budget ? budget.explicitlyShared : null,
    budgetReferenceCount: budget ? budget.referenceCount : null,
  }
}

/**
 * The accelerator's slice of the cap is spent on change polls, never planned
 * for scheduled inventory or insights (released while the accelerator is off).
 */
export const googleAcceleratorReservedShare = (): number =>
  isAdsChangeFeedEnabled() ? GOOGLE_ACCELERATOR_SHARE_OF_CAP : 0

export const googleInventoryAdapter: AdsInventoryAdapter = {
  network: "google",
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.google,
  runOperations: countInventoryRunOperations("google"),
  async inventoryDailyBudget(workspaceId, activeWorkspaceCount) {
    const token = await googleReadTokenOf(workspaceId)
    if ("failure" in token) {
      return 0
    }
    const budgets = sharedCapInventoryBudgets({
      dailyCap: getGoogleDailyCap(token.token.accessLevel),
      workspaceShare: WORKSPACE_SHARE_OF_CREDENTIAL_CAP,
      reservedShare: googleAcceleratorReservedShare(),
    })
    return budgets
      ? fairInventoryDailyBudget({ ...budgets, activeWorkspaceCount })
      : null
  },

  async readAccounts({ workspaceId, credentialId, jobClass, heartbeat }) {
    const callResult = await loadGoogleCall(workspaceId)
    if ("failure" in callResult) {
      // The authorization id is the connection's own id (what the access paths store), never the workspace's.
      const connectionId =
        callResult.failure.category === "reconnectRequired"
          ? ((await integrationGoogleAdsService.getSetup(workspaceId))
              ?.integration.id ?? null)
          : null
      return {
        ...NOT_CONNECTED_READ,
        failure: callResult.failure,
        lostAuthorizations: connectionId
          ? [{ kind: "googleAds", id: connectionId }]
          : [],
      }
    }
    const call = { ...callResult.call, credentialId }
    const customerRead = await sendAdmittedRequest(
      call,
      jobClass,
      heartbeat,
      async () =>
        integrationGoogleAds.runAction("getCustomerSummary", {
          ctx: await googleActionContextOf(call),
          props: {
            developerToken: call.token.developerToken,
            customerId: call.integration.customerId,
          },
        }),
    )
    if ("failure" in customerRead) {
      return {
        ...NOT_CONNECTED_READ,
        failure: customerRead.failure,
        lostAuthorizations:
          customerRead.failure.category === "reconnectRequired"
            ? [{ kind: "googleAds", id: call.integration.id }]
            : [],
      }
    }
    const summary = customerRead.value
    if (!summary) {
      return { ...NOT_CONNECTED_READ, failure: { category: "permission" } }
    }
    const authorization = {
      kind: "googleAds" as const,
      id: call.integration.id,
    }
    return {
      // One connected customer: a complete read of it is a complete discovery.
      accounts: [
        {
          accountKey: summary.id,
          name: summary.name,
          currency: summary.currencyCode,
          timezone: summary.timeZone,
          status: toGoogleAccountStatus(summary.status),
          providerStatus: summary.status,
          selected: true,
          access: [
            {
              authorizationKind: authorization.kind,
              authorizationId: authorization.id,
              loginCustomerId: call.integration.loginCustomerId,
            },
          ],
        },
      ],
      isComplete: true,
      verifiedAuthorizations: [authorization],
      lostAuthorizations: [],
      failure: null,
    }
  },

  async readInventory({
    workspaceId,
    credentialId,
    accountKey,
    currency,
    timezone,
    jobClass,
    heartbeat,
  }) {
    const callResult = await loadGoogleCall(workspaceId)
    if ("failure" in callResult) {
      return { outcome: "failed", failure: callResult.failure }
    }
    const call = { ...callResult.call, credentialId }
    // The connection reads ONE customer. A job queued for another one (the
    // connection was switched since) must not store this customer's inventory
    // under that account: it fails, and the next discovery fixes the plan.
    if (
      stripNonDigits(call.integration.customerId) !== stripNonDigits(accountKey)
    ) {
      return { outcome: "failed", failure: { category: "permission" } }
    }
    const campaigns = await readInventoryLevel(
      call,
      jobClass,
      heartbeat,
      "campaign",
    )
    if ("failure" in campaigns) {
      return { outcome: "failed", failure: campaigns.failure }
    }
    const adGroups = await readInventoryLevel(
      call,
      jobClass,
      heartbeat,
      "adGroup",
    )
    if ("failure" in adGroups) {
      return { outcome: "failed", failure: adGroups.failure }
    }
    const ads = await readInventoryLevel(call, jobClass, heartbeat, "ad")
    if ("failure" in ads) {
      return { outcome: "failed", failure: ads.failure }
    }
    // The query asks for one row more than the bound: more is a cut list, never a complete one.
    const isTruncated = [campaigns.value, adGroups.value, ads.value].some(
      (rows) => rows.length > GOOGLE_ADS_LEVEL_ROW_LIMIT,
    )
    const takeWithinRowLimit = <T>(rows: T[]) =>
      rows.slice(0, GOOGLE_ADS_LEVEL_ROW_LIMIT)
    return {
      outcome: isTruncated ? "partial" : "complete",
      campaigns: takeWithinRowLimit(campaigns.value).map((entity) =>
        toCampaignRow(entity, currency, timezone),
      ),
      adSets: takeWithinRowLimit(adGroups.value).map(toAdSetRow),
      ads: takeWithinRowLimit(ads.value).map(
        (entity): InventoryAdRow => ({
          ...toEntityRow(entity),
          campaignKey: entity.campaignId,
          adSetKey: entity.adGroupId ?? "",
          creativeKey: entity.adId,
          aliasKeys: [],
        }),
      ),
      unreadFields: GOOGLE_UNREAD_INVENTORY_FIELDS,
    }
  },
}
