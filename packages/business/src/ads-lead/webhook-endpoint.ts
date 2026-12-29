import { integrationGoogleAdsRepository } from "@chatbotx.io/database/repositories"
import {
  type AdsLeadWebhookEndpointRow,
  adsLeadWebhookEndpointRepository,
} from "@chatbotx.io/database/repositories/ads-lead/webhook-endpoint"
import { ensureGoogleLeadFloor } from "./capability"
import { adsLeadException } from "./errors"
import {
  endpointKeyHint,
  generateEndpointSecret,
  hashEndpointKey,
} from "./webhook-endpoint-key"

/** The network of the one kind of endpoint there is today. */
export const GOOGLE_LEAD_NETWORK = "google"

/** How long the previous key keeps working after a rotation, while the new one is pasted into Google Ads. */
export const PREVIOUS_KEY_GRACE_MS = 24 * 60 * 60 * 1000

/** What an endpoint shows: never a hash. The URL is built where the origin is known, from `publicId`. */
export type LeadWebhookEndpointView = {
  id: string
  network: string
  adAccountId: string
  adAccountName: string | null
  publicId: string
  keyHint: string
  previousKeyUntil: Date | null
  lastReceivedAt: Date | null
  lastTestReceivedAt: Date | null
  createdAt: Date
}

/** When the last old key stops working; null when none still works. */
const latestPreviousKeyUntil = (
  previousKeys: AdsLeadWebhookEndpointRow["previousKeys"],
): Date | null => {
  const times = previousKeys
    .map((previous) => new Date(previous.until))
    .filter((until) => until.getTime() > Date.now())
  return times.length > 0
    ? new Date(Math.max(...times.map((until) => until.getTime())))
    : null
}

const toView = (
  row: AdsLeadWebhookEndpointRow,
  adAccountName: string | null,
): LeadWebhookEndpointView => ({
  id: row.id,
  network: row.network,
  adAccountId: row.adAccountId,
  adAccountName,
  publicId: row.publicId,
  keyHint: row.keyHint,
  previousKeyUntil: latestPreviousKeyUntil(row.previousKeys),
  lastReceivedAt: row.lastReceivedAt,
  lastTestReceivedAt: row.lastTestReceivedAt,
  createdAt: row.createdAt,
})

/** The key is returned once, by the call that made it. */
export type LeadWebhookEndpointWithKey = LeadWebhookEndpointView & {
  key: string
}

const accountNameOf = async (
  workspaceId: string,
  adAccountId: string,
): Promise<string | null> => {
  const googleAds = await integrationGoogleAdsRepository.findByWorkspaceId({
    workspaceId,
  })
  return googleAds?.customerId === adAccountId
    ? (googleAds.descriptiveName ?? null)
    : null
}

/** The public lead form addresses of a workspace: create, list, rotate the key, delete. */
export const adsLeadWebhookEndpointService = {
  async list(workspaceId: string): Promise<LeadWebhookEndpointView[]> {
    const rows =
      await adsLeadWebhookEndpointRepository.listByWorkspace(workspaceId)
    return await Promise.all(
      rows.map(async (row) =>
        toView(row, await accountNameOf(workspaceId, row.adAccountId)),
      ),
    )
  },

  /** Makes the address of the workspace's connected Google Ads account. The account comes from the connection, never from the caller. */
  async createForGoogle(input: {
    workspaceId: string
  }): Promise<LeadWebhookEndpointWithKey> {
    const googleAds = await integrationGoogleAdsRepository.findByWorkspaceId({
      workspaceId: input.workspaceId,
    })
    if (!googleAds) {
      throw adsLeadException("googleNotConnected")
    }
    // Before the first lead can arrive, processes that cannot process Google leads stop processing.
    await ensureGoogleLeadFloor()
    const key = generateEndpointSecret()
    const row = await adsLeadWebhookEndpointRepository.insert({
      workspaceId: input.workspaceId,
      network: GOOGLE_LEAD_NETWORK,
      adAccountId: googleAds.customerId,
      publicId: generateEndpointSecret(),
      keyHash: await hashEndpointKey(key),
      keyHint: endpointKeyHint(key),
    })
    if (!row) {
      throw adsLeadException("endpointExists")
    }
    return { ...toView(row, googleAds.descriptiveName ?? null), key }
  },

  async rotateKey(input: {
    workspaceId: string
    id: string
  }): Promise<LeadWebhookEndpointWithKey> {
    const key = generateEndpointSecret()
    const row = await adsLeadWebhookEndpointRepository.rotateKey({
      workspaceId: input.workspaceId,
      id: input.id,
      keyHash: await hashEndpointKey(key),
      keyHint: endpointKeyHint(key),
      previousKeyUntil: new Date(Date.now() + PREVIOUS_KEY_GRACE_MS),
    })
    if (!row) {
      throw adsLeadException("endpointNotFound")
    }
    return {
      ...toView(row, await accountNameOf(input.workspaceId, row.adAccountId)),
      key,
    }
  },

  /** Removes the address: deliveries to it are refused from then on. Leads already stored stay. */
  async delete(input: { workspaceId: string; id: string }): Promise<void> {
    const isDeleted = await adsLeadWebhookEndpointRepository.delete(input)
    if (!isDeleted) {
      throw adsLeadException("endpointNotFound")
    }
  },
}
