import type { AdsPhoneCountMode } from "@chatbotx.io/database/partials"
import { adsSettingsRepository } from "@chatbotx.io/database/repositories/ads-settings"
import type { z } from "zod"
import type { adsSettingsSchema } from "./schema"

/** What a workspace that never saved a setting gets. */
export const DEFAULT_PHONE_COUNT_MODE: AdsPhoneCountMode = "perAdClick"

export type AdsSettings = z.infer<typeof adsSettingsSchema>

class AdsSettingsService {
  async get(workspaceId: string): Promise<AdsSettings> {
    return {
      phoneCountMode:
        (await adsSettingsRepository.findPhoneCountMode(workspaceId)) ??
        DEFAULT_PHONE_COUNT_MODE,
    }
  }

  async update(workspaceId: string, input: AdsSettings): Promise<AdsSettings> {
    await adsSettingsRepository.upsertPhoneCountMode({
      workspaceId,
      phoneCountMode: input.phoneCountMode,
    })
    return { phoneCountMode: input.phoneCountMode }
  }
}

export const adsSettingsService = new AdsSettingsService()
