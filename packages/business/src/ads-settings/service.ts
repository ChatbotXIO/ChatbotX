import {
  type AdsPhoneCountMode,
  DEFAULT_ADS_PHONE_COUNT_MODE,
} from "@chatbotx.io/database/partials"
import {
  type AdsSettingsChange,
  adsSettingsRepository,
} from "@chatbotx.io/database/repositories/ads-settings"
import type { z } from "zod"
import { requestRediscoveryAfterChange } from "../ads-sync/rediscovery"
import type { adsSettingsSchema, updateAdsSettingsSchema } from "./schema"

/** What a workspace that never saved a setting gets. */
export const DEFAULT_PHONE_COUNT_MODE: AdsPhoneCountMode =
  DEFAULT_ADS_PHONE_COUNT_MODE

export type AdsSettings = z.infer<typeof adsSettingsSchema>
export type UpdateAdsSettings = z.infer<typeof updateAdsSettingsSchema>
export type AdAccountSelection = AdsSettings["adAccounts"]

const unique = (ids: string[] | null): string[] | null =>
  ids ? [...new Set(ids)] : null

class AdsSettingsService {
  async get(workspaceId: string): Promise<AdsSettings> {
    const row = await adsSettingsRepository.findSettings(workspaceId)
    return {
      phoneCountMode: row?.phoneCountMode ?? DEFAULT_PHONE_COUNT_MODE,
      adAccounts: {
        meta: row?.metaAdAccountIds ?? null,
        tiktok: row?.tiktokAdvertiserIds ?? null,
      },
    }
  }

  /** The per-network ad accounts the Ads menu works with; `null` is every account. */
  async getAdAccountSelection(
    workspaceId: string,
  ): Promise<AdAccountSelection> {
    return (await this.get(workspaceId)).adAccounts
  }

  async update(
    workspaceId: string,
    input: UpdateAdsSettings,
  ): Promise<AdsSettings> {
    const change: AdsSettingsChange = {
      ...(input.phoneCountMode === undefined
        ? {}
        : { phoneCountMode: input.phoneCountMode }),
      ...(input.adAccounts?.meta === undefined
        ? {}
        : { metaAdAccountIds: unique(input.adAccounts.meta) }),
      ...(input.adAccounts?.tiktok === undefined
        ? {}
        : { tiktokAdvertiserIds: unique(input.adAccounts.tiktok) }),
    }
    if (Object.keys(change).length > 0) {
      await adsSettingsRepository.upsertSettings({ workspaceId, change })
    }
    // A new account choice changes which accounts sync: list and plan again now, not in six hours.
    if (
      change.metaAdAccountIds !== undefined ||
      change.tiktokAdvertiserIds !== undefined
    ) {
      await requestRediscoveryAfterChange(workspaceId)
    }
    return await this.get(workspaceId)
  }
}

export const adsSettingsService = new AdsSettingsService()
