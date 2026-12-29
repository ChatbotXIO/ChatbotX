import type { DatabaseClient } from "@chatbotx.io/database/client"
import type {
  InventoryAdRow,
  InventoryAdSetRow,
  InventoryCampaignRow,
  InventoryEntityRow,
} from "@chatbotx.io/database/repositories"
import {
  classifyTiktokAdsFailure,
  getAdvertiserInfo,
  listAdGroupsPage,
  listAdsPage,
  listAdvertisers,
  listCampaignsPage,
  listSmartPlusAdsByIds,
  TIKTOK_FILTER_MAX_IDS,
  type TiktokAd,
  type TiktokAdGroup,
  type TiktokCampaign,
  type TiktokListPage,
} from "@chatbotx.io/integration-tiktok-ads"
import {
  canonicalAdIdOf,
  isTiktokDeleted,
} from "../../ads-analytics/tiktok-network-rows"
import {
  failureOfTiktokRead,
  MAX_PAGES,
} from "../../ads-analytics/tiktok-reporting-access"
import { adsSettingsService } from "../../ads-settings/service"
import { integrationTiktokAdsService } from "../../integration-tiktok-ads/service"
import type { AdmissionRequest, AdmissionResult } from "../admission"
import { createAdmissionWaiter } from "../admission-wait"
import {
  type BulkJobClass,
  countInventoryRunOperations,
  fairInventoryDailyBudget,
  PER_WINDOW_BUDGETS,
  perWindowInventoryBudgets,
} from "../cost-model"
import { SYNC_CREDENTIAL_TYPE_BY_NETWORK } from "../credential-scope"
import {
  toDecimalString,
  toTiktokAccountStatus,
  toTiktokEntityStatus,
} from "../status-map"
import {
  type AdsInventoryAdapter,
  NOT_CONNECTED_READ,
  type ReadFailure,
  toReadFailure,
  toRefusedReadFailure,
} from "../types"

const SYNC_CATEGORY_BY_ACCESS_FAILURE = {
  notConnected: "notConnected",
  unreadable: "reconnectRequired",
  credentialMissing: "transient",
} as const

/** Advertiser ids per `advertiser/info` call: the docs state no maximum, so a conservative batch. */
const ADVERTISER_INFO_BATCH_SIZE = 20

/** The connection's token and app, plus the effective credential its admission is charged to. */
type TiktokAccess = {
  accessToken: string
  appId: string
  secret: string
  credentialId: string
}
type TiktokCallResult<T> = { value: T } | { failure: ReadFailure }

/** The admission of one run's requests (`createAdmissionWaiter`): a window that reopens soon is waited out. */
type AdmitRequest = (request: AdmissionRequest) => Promise<AdmissionResult>

/**
 * ONE TikTok request: admitted first (bulk budget, then the per-second and
 * per-minute gate of `chargeTiktokRequest`, which `admitBulkRead` calls), then
 * sent; a failed answer opens the same throttle gates the report path opens.
 */
export async function sendAdmittedRequest<T>(input: {
  heartbeat: () => Promise<void>
  admit: AdmitRequest
  access: TiktokAccess
  workspaceId: string
  jobClass: BulkJobClass
  advertiserId: string
  endpoint: string
  read: (accessToken: string) => Promise<T>
}): Promise<TiktokCallResult<T>> {
  await input.heartbeat()
  const admission = await input.admit({
    workspaceId: input.workspaceId,
    jobClass: input.jobClass,
    target: {
      network: "tiktok",
      credentialId: input.access.credentialId,
      appId: input.access.appId,
      advertiserId: input.advertiserId,
      endpoint: input.endpoint,
    },
  })
  if (!admission.admitted) {
    return { failure: toRefusedReadFailure(admission) }
  }
  try {
    return { value: await input.read(input.access.accessToken) }
  } catch (err) {
    // 40002 (parameter error): our request is wrong, a retry never helps.
    if (classifyTiktokAdsFailure(err) === "requestInvalid") {
      return { failure: { category: "invalidRequest" } }
    }
    return {
      failure: toReadFailure(
        await failureOfTiktokRead(
          {
            appId: input.access.appId,
            advertiserId: input.advertiserId,
            endpoint: input.endpoint,
          },
          err,
        ),
      ),
    }
  }
}

/** The lost authorization of a failed read: the connection's own id when its token needs a reconnect. */
async function listLostConnections(
  workspaceId: string,
  failure: ReadFailure,
): Promise<{ kind: "tiktokAds"; id: string }[]> {
  if (failure.category !== "reconnectRequired") {
    return []
  }
  const connectionId =
    await integrationTiktokAdsService.findConnectionId(workspaceId)
  return connectionId ? [{ kind: "tiktokAds", id: connectionId }] : []
}

export async function loadTiktokAccess(
  workspaceId: string,
  credentialId: string,
): Promise<
  | {
      access: TiktokAccess
      advertiserIds: string[]
      connectionId: string
      /** The stored (encrypted) authorization the token came from: what the listing's write is bound to. */
      storedAuth: unknown
    }
  | { failure: ReadFailure }
> {
  const reportingAccess =
    await integrationTiktokAdsService.readReportingAccess(workspaceId)
  if (!("row" in reportingAccess)) {
    return {
      failure: {
        category: SYNC_CATEGORY_BY_ACCESS_FAILURE[reportingAccess.kind],
      },
    }
  }
  return {
    access: {
      accessToken: reportingAccess.accessToken,
      appId: reportingAccess.appId,
      secret: reportingAccess.secret,
      credentialId,
    },
    advertiserIds: reportingAccess.row.advertisers.map(
      (entry) => entry.advertiserId,
    ),
    connectionId: reportingAccess.row.id,
    storedAuth: reportingAccess.row.auth,
  }
}

type FetchListPage<T> = (
  token: string,
  advertiserId: string,
  page: number,
) => Promise<TiktokListPage<T>>

/** Every page of a list, each admitted; more than `MAX_PAGES` is a cut list, never a complete one. */
async function readPages<T>(input: {
  heartbeat: () => Promise<void>
  admit: AdmitRequest
  access: TiktokAccess
  workspaceId: string
  jobClass: BulkJobClass
  advertiserId: string
  endpoint: string
  fetchPage: FetchListPage<T>
}): Promise<TiktokCallResult<{ entities: T[]; isTruncated: boolean }>> {
  const entities: T[] = []
  for (let page = 1; ; page += 1) {
    if (page > MAX_PAGES) {
      return { value: { entities, isTruncated: true } }
    }
    const pageRead = await sendAdmittedRequest({
      ...input,
      read: (token) => input.fetchPage(token, input.advertiserId, page),
    })
    if ("failure" in pageRead) {
      return pageRead
    }
    entities.push(...pageRead.value.items)
    if (page >= pageRead.value.totalPage) {
      return { value: { entities, isTruncated: false } }
    }
  }
}

function toBudgetColumns(
  budget: TiktokCampaign["budget"],
): Pick<InventoryEntityRow, "dailyBudget" | "lifetimeBudget"> {
  // TikTok budgets are decimal amounts of the advertiser's currency (docs only).
  if (!budget) {
    return { dailyBudget: null, lifetimeBudget: null }
  }
  const budgetAmount = toDecimalString(Math.round(budget.amount * 100), 2)
  if (budget.mode === "BUDGET_MODE_TOTAL") {
    return { dailyBudget: null, lifetimeBudget: budgetAmount }
  }
  return budget.mode === "BUDGET_MODE_INFINITE"
    ? { dailyBudget: null, lifetimeBudget: null }
    : { dailyBudget: budgetAmount, lifetimeBudget: null }
}

function toEntityRow(input: {
  id: string
  name: string | null
  operationStatus: string | null
  secondaryStatus: string | null
  budget: TiktokCampaign["budget"]
  currency: string | null
}): InventoryEntityRow {
  const isDeleted = isTiktokDeleted(input)
  return {
    key: input.id,
    name: input.name,
    configuredStatus: input.operationStatus,
    effectiveStatus: input.secondaryStatus,
    status: toTiktokEntityStatus({ isDeleted, ...input }),
    providerStatus: input.secondaryStatus ?? input.operationStatus,
    statusReasons: [],
    reviewStatus: null,
    ...toBudgetColumns(input.budget),
    spendCap: null,
    budgetCurrency: input.currency,
    startAt: null,
    endAt: null,
  }
}

const splitIntoBatches = <T>(items: readonly T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) =>
    items.slice(index * size, (index + 1) * size),
  )

export const tiktokInventoryAdapter: AdsInventoryAdapter = {
  network: "tiktok",
  credentialType: SYNC_CREDENTIAL_TYPE_BY_NETWORK.tiktok,
  runOperations: countInventoryRunOperations("tiktok"),
  inventoryDailyBudget: (_workspaceId, activeWorkspaceCount) =>
    Promise.resolve(
      fairInventoryDailyBudget({
        ...perWindowInventoryBudgets(PER_WINDOW_BUDGETS.tiktok),
        activeWorkspaceCount,
      }),
    ),

  async readAccounts({ workspaceId, credentialId, jobClass, heartbeat }) {
    const tiktokAccess = await loadTiktokAccess(workspaceId, credentialId)
    if ("failure" in tiktokAccess) {
      return {
        ...NOT_CONNECTED_READ,
        failure: tiktokAccess.failure,
        // The authorization id is the connection's own id (what the access paths store), never the workspace's.
        lostAuthorizations: await listLostConnections(
          workspaceId,
          tiktokAccess.failure,
        ),
      }
    }
    const selection =
      await adsSettingsService.getAdAccountSelection(workspaceId)
    const selectedAdvertiserIds = selection.tiktok
      ? new Set(selection.tiktok)
      : null
    // A fresh listing of the token, not the advertisers stored at connect: an advertiser shared
    // with the token since then appears, one removed from it goes.
    const admit = createAdmissionWaiter({ heartbeat })
    const listingRead = await sendAdmittedRequest({
      heartbeat,
      admit,
      access: tiktokAccess.access,
      workspaceId,
      jobClass,
      advertiserId: tiktokAccess.advertiserIds[0] ?? tiktokAccess.connectionId,
      endpoint: "oauth2/advertiser/get",
      read: (token) =>
        listAdvertisers(
          {
            appId: tiktokAccess.access.appId,
            secret: tiktokAccess.access.secret,
          },
          token,
        ),
    })
    if ("failure" in listingRead) {
      return {
        ...NOT_CONNECTED_READ,
        failure: listingRead.failure,
        lostAuthorizations:
          listingRead.failure.category === "reconnectRequired"
            ? [{ kind: "tiktokAds", id: tiktokAccess.connectionId }]
            : [],
      }
    }
    const advertiserIds = listingRead.value.map((entry) => entry.advertiserId)
    // Written by discovery under its claim, and only while this grant is still the workspace's:
    // a listing of a replaced token never overwrites the new grant's advertisers.
    const writeConnection = (tx: DatabaseClient) =>
      integrationTiktokAdsService.replaceAdvertisersOfGrant(
        {
          workspaceId,
          connectionId: tiktokAccess.connectionId,
          expectedAuth: tiktokAccess.storedAuth,
          advertisers: listingRead.value,
        },
        tx,
      )
    const [firstAdvertiserId] = advertiserIds
    if (!firstAdvertiserId) {
      // A connection with no advertiser: an empty complete list.
      return {
        accounts: [],
        isComplete: true,
        verifiedAuthorizations: [
          { kind: "tiktokAds", id: tiktokAccess.connectionId },
        ],
        lostAuthorizations: [],
        failure: null,
        writeConnection,
      }
    }
    // The documentation gives no maximum of advertiser ids per call, so the
    // read goes in small batches (docs only, not checked on a real account).
    const advertiserInfos: Awaited<ReturnType<typeof getAdvertiserInfo>> = []
    for (const advertiserIdBatch of splitIntoBatches(
      advertiserIds,
      ADVERTISER_INFO_BATCH_SIZE,
    )) {
      const advertiserInfoRead = await sendAdmittedRequest({
        heartbeat,
        admit,
        access: tiktokAccess.access,
        workspaceId,
        jobClass,
        advertiserId: advertiserIdBatch[0] ?? firstAdvertiserId,
        endpoint: "advertiser/info",
        read: (token) => getAdvertiserInfo(token, advertiserIdBatch),
      })
      if ("failure" in advertiserInfoRead) {
        return {
          ...NOT_CONNECTED_READ,
          failure: advertiserInfoRead.failure,
          lostAuthorizations:
            advertiserInfoRead.failure.category === "reconnectRequired"
              ? [{ kind: "tiktokAds", id: tiktokAccess.connectionId }]
              : [],
        }
      }
      advertiserInfos.push(...advertiserInfoRead.value)
    }
    const authorization = {
      kind: "tiktokAds" as const,
      id: tiktokAccess.connectionId,
    }
    const advertiserInfoById = new Map(
      advertiserInfos.map((entry) => [entry.advertiserId, entry]),
    )
    return {
      accounts: listingRead.value.map(({ advertiserId, name }) => {
        const advertiserInfo = advertiserInfoById.get(advertiserId)
        return {
          accountKey: advertiserId,
          name: advertiserInfo?.name ?? name,
          currency: advertiserInfo?.currency ?? null,
          timezone: advertiserInfo?.timezone ?? null,
          // The ad account's own `status` (docs only, not checked on a real account); unknown stays `other`.
          status: toTiktokAccountStatus(advertiserInfo?.status ?? null),
          providerStatus: advertiserInfo?.status ?? null,
          selected:
            selectedAdvertiserIds === null ||
            selectedAdvertiserIds.has(advertiserId),
          access: [
            {
              authorizationKind: authorization.kind,
              authorizationId: authorization.id,
              loginCustomerId: null,
            },
          ],
        }
      }),
      isComplete: true,
      verifiedAuthorizations: [authorization],
      lostAuthorizations: [],
      failure: null,
      writeConnection,
    }
  },

  async readInventory({
    workspaceId,
    credentialId,
    accountKey,
    currency,
    jobClass,
    heartbeat,
  }) {
    const tiktokAccess = await loadTiktokAccess(workspaceId, credentialId)
    if ("failure" in tiktokAccess) {
      return { outcome: "failed", failure: tiktokAccess.failure }
    }
    const requestInput = {
      heartbeat,
      // One waiter for the whole pass: an account larger than one window's allowance waits for the
      // next window and resumes the same request instead of discarding what it read.
      admit: createAdmissionWaiter({ heartbeat }),
      access: tiktokAccess.access,
      workspaceId,
      jobClass,
      advertiserId: accountKey,
    }
    const campaigns = await readPages<TiktokCampaign>({
      ...requestInput,
      endpoint: "campaign/get",
      fetchPage: listCampaignsPage,
    })
    if ("failure" in campaigns) {
      return { outcome: "failed", failure: campaigns.failure }
    }
    const adGroups = await readPages<TiktokAdGroup>({
      ...requestInput,
      endpoint: "adgroup/get",
      fetchPage: listAdGroupsPage,
    })
    if ("failure" in adGroups) {
      return { outcome: "failed", failure: adGroups.failure }
    }
    const ads = await readPages<TiktokAd>({
      ...requestInput,
      endpoint: "ad/get",
      fetchPage: listAdsPage,
    })
    if ("failure" in ads) {
      return { outcome: "failed", failure: ads.failure }
    }
    // Upgraded Smart+: `/ad/get/` lists creatives; the ad's own name and switch come from its own endpoint.
    const smartPlusIds = [
      ...new Set(ads.value.entities.flatMap((ad) => ad.smartPlusAdId ?? [])),
    ]
    const smartPlusAdById = new Map<
      string,
      {
        name: string | null
        operationStatus: string | null
        secondaryStatus: string | null
      }
    >()
    for (const smartPlusIdBatch of splitIntoBatches(
      smartPlusIds,
      TIKTOK_FILTER_MAX_IDS,
    )) {
      const smartPlusRead = await sendAdmittedRequest({
        ...requestInput,
        endpoint: "smart_plus/ad/get",
        read: (token) =>
          listSmartPlusAdsByIds(token, accountKey, smartPlusIdBatch),
      })
      if ("failure" in smartPlusRead) {
        return { outcome: "failed", failure: smartPlusRead.failure }
      }
      for (const smartPlusAd of smartPlusRead.value) {
        smartPlusAdById.set(smartPlusAd.smartPlusAdId, smartPlusAd)
      }
    }
    return {
      outcome:
        campaigns.value.isTruncated ||
        adGroups.value.isTruncated ||
        ads.value.isTruncated
          ? "partial"
          : "complete",
      campaigns: campaigns.value.entities.map(
        (campaign): InventoryCampaignRow => ({
          ...toEntityRow({ ...campaign, currency }),
          // The objective, never the automation type (`campaign_automation_type`).
          objective: campaign.objectiveType,
          bidStrategy: null,
          budgetKey: null,
          isBudgetShared: null,
          budgetReferenceCount: null,
        }),
      ),
      adSets: adGroups.value.entities.map(
        (adGroup): InventoryAdSetRow => ({
          ...toEntityRow({ ...adGroup, currency }),
          campaignKey: adGroup.campaignId ?? "",
          bidStrategy: null,
          bidAmount: null,
        }),
      ),
      ads: toTiktokAdRows(ads.value.entities, smartPlusAdById, currency),
      // Schedule and bid fields are not read yet: the official Get ad groups page could not be read to confirm their time zone and format.
      unreadFields: {
        campaign: ["spendCap", "startAt", "endAt", "bidStrategy"],
        adSet: ["spendCap", "startAt", "endAt", "bidStrategy", "bidAmount"],
      },
    }
  },
}

/**
 * One row per ad the seller sees (`canonicalAdIdOf`): an Upgraded Smart+ ad
 * takes its own name and switch from the Smart+ endpoint, and every creative id
 * a click can carry stays as an alias.
 */
function toTiktokAdRows(
  ads: readonly TiktokAd[],
  smartPlusAdById: ReadonlyMap<
    string,
    {
      name: string | null
      operationStatus: string | null
      secondaryStatus: string | null
    }
  >,
  currency: string | null,
): InventoryAdRow[] {
  const adRowByKey = new Map<string, InventoryAdRow>()
  for (const ad of ads) {
    const adKey = canonicalAdIdOf(ad)
    const smartPlusAd = ad.smartPlusAdId
      ? smartPlusAdById.get(ad.smartPlusAdId)
      : undefined
    const aliasKeys = [ad.adId, ad.adIdV2].flatMap((id) =>
      id && id !== adKey ? [id] : [],
    )
    const existing = adRowByKey.get(adKey)
    if (existing) {
      existing.aliasKeys = [...new Set([...existing.aliasKeys, ...aliasKeys])]
      continue
    }
    adRowByKey.set(adKey, {
      ...toEntityRow({
        id: adKey,
        name: smartPlusAd?.name ?? ad.name,
        operationStatus: smartPlusAd?.operationStatus ?? ad.operationStatus,
        secondaryStatus: smartPlusAd?.secondaryStatus ?? ad.secondaryStatus,
        budget: null,
        currency,
      }),
      campaignKey: ad.campaignId ?? "",
      adSetKey: ad.adGroupId ?? "",
      creativeKey: ad.smartPlusAdId ? ad.adId : null,
      aliasKeys: [...new Set(aliasKeys)],
    })
  }
  return [...adRowByKey.values()]
}
